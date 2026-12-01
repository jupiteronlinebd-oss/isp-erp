#!/usr/bin/env node
/**
 * Optional LAN-side read-only SNMP collector for JupiterBD ERP.
 * Runs on an already-available machine that can reach OLT UDP/161.
 * Requires: npm install net-snmp (on the collector machine only).
 * Only subtree/GET-BULK operations are used. There are NO SNMP SET calls.
 */
import { readFile } from "node:fs/promises";
import { collectWithQueue, deliverSnmpBatch, collectSnmpPaths,pullOracleSnmpConfig,verifyOracleSnmpConfig,walkSnmpColumn,assertUniqueSnmpItemKeys } from "./snmp-collector-delivery.mjs";

const configPath = process.argv[2] || process.env.OLT_COLLECTOR_CONFIG;
if (!configPath) throw new Error("Usage: node olt-snmp-readonly-collector.mjs ./collector.json");
const config = JSON.parse(await readFile(configPath, "utf8"));
const token = process.env.OLT_COLLECTOR_TOKEN || "";
if (token.length < 32) throw new Error("A >=32-character OLT_COLLECTOR_TOKEN is required");
const endpoint = new URL(config.endpoint);
if (endpoint.protocol !== "https:" || endpoint.pathname !== "/api/olt/collector" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
  throw new Error("Collector endpoint must be an HTTPS /api/olt/collector URL");
}
if (!Array.isArray(config.olts) || !config.olts.length) throw new Error("At least one OLT must be configured");
const interval = Number(config.interval_seconds || 60);
if (!Number.isSafeInteger(interval) || interval < 30 || interval > 3600) throw new Error("interval_seconds must be 30–3600");
const library = await import("net-snmp");
const snmp = library.default || library;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let running = true;
process.on("SIGINT", () => { running = false; });
process.on("SIGTERM", () => { running = false; });

function fromEnv(name) {
  if (typeof name !== "string" || !/^[A-Z][A-Z0-9_]+$/.test(name) || !process.env[name]) {
    throw new Error("Missing collector environment secret for " + String(name));
  }
  return process.env[name];
}
function sessionFor(olt,credential=null) {
  const port = olt.port === undefined ? 161 : Number(olt.port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid SNMP UDP port for OLT " + olt.device_id);
  }
  const options = { port, retries: 1, timeout: olt.workspace_timeout_ms??4000, transport: "udp4" };
  if (olt.snmp_version === "v2c") {
    return snmp.createSession(olt.host, credential?.community ?? fromEnv(olt.community_env), { ...options, version: snmp.Version2c });
  }
  if (olt.snmp_version === "v3") {
    // A dedicated read-only SNMPv3 authPriv account is recommended.
    return snmp.createV3Session(olt.host, {
      name: olt.user,
      level: snmp.SecurityLevel.authPriv,
      authProtocol: snmp.AuthProtocols.sha,
      authKey: credential?.auth_password ?? fromEnv(olt.auth_key_env),
      privProtocol: snmp.PrivProtocols.aes,
      privKey: credential?.privacy_password ?? fromEnv(olt.priv_key_env)
    }, options);
  }
  throw new Error("SNMP version must be v2c or v3");
}
function rawText(v, encoding) {
  if (Buffer.isBuffer(v)) return encoding === "hex" ? v.toString("hex").toUpperCase() : v.toString("utf8").trim();
  return String(v ?? "").trim();
}
function validOid(oid) {
  return typeof oid === "string" && /^1(?:\.\d+){3,}$/.test(oid);
}
async function walk(session, oid) {
  if (!validOid(oid)) throw new Error("Invalid or unverified vendor OID: " + String(oid));
  const rows=await walkSnmpColumn(session,oid,{
    repetitions:10,maxRows:15000,
    parseIndex:suffix=>/^\d+(?:\.\d+)*$/.test(suffix)?suffix:null,
    isVarbindError:vb=>snmp.isVarbindError(vb)
  });
  return Array.from(rows,([suffix,value])=>({suffix,value}));
}
async function sampleTable(session, type, fields) {
  if (!Array.isArray(fields) || !fields.length) return [];
  const rows = new Map();
  for (const column of fields) {
    if (!["key","pon_key","status","rx_power_dbm","tx_power_dbm",...(type==="onu"?["distance_m"]:[])].includes(column.field)) throw new Error("Unsupported SNMP field");
    if (column.field === "status" && (!column.value_map || typeof column.value_map !== "object")) {
      throw new Error("Status enumeration must be verified and explicitly mapped");
    }
    const values = await walk(session, column.oid);
    for (const entry of values) {
      const row = rows.get(entry.suffix) || { type, key: (type === "pon" ? "PON-" : "ONU-") + entry.suffix, status: "unknown" };
      const value = rawText(entry.value, column.encoding);
      if (column.field === "status") {
        // Status mappings are vendor/model-specific. Unrecognized values remain unknown.
        const mapped = String(column.value_map[value] || "unknown").toLowerCase();
        const allowed = type === "pon" ? ["up", "down", "degraded", "unknown"] : ["online", "offline", "los", "unknown"];
        if (!allowed.includes(mapped)) throw new Error("Invalid verified " + type + " status mapping: " + mapped);
        row.status = mapped;
      } else if (column.field === "distance_m") {
        const factor=Number(column.scale ?? 1);
        const metres=Number(value)*factor;
        if (value.trim() && factor>0 && Number.isFinite(metres) && metres>=0 && metres<=200000)
          row.distance_m=Math.round(metres);
      } else if (column.field === "rx_power_dbm" || column.field === "tx_power_dbm") {
        const multiplier = column.scale === undefined ? 1 : Number(column.scale);
        const reading = Number(value) * multiplier;
        if (value && Number.isFinite(reading) && reading >= -80 && reading <= 25) {
          row[column.field] = Math.round(reading * 1000) / 1000;
        } else if (value) {
          // Ignore invalid vendor sentinel/scale values instead of rejecting an entire batch.
          console.warn("OLT optical value outside accepted dBm range; omitting", type, column.field, entry.suffix);
        }
      } else if (value) row[column.field] = value;
      rows.set(entry.suffix, row);
    }
  }
  // Match the receiver's item-key contract before batching: a malformed
  // vendor-provided key must not block every other valid ONU/PON reading.
  const validKey = value => typeof value === "string" && value.length > 0 &&
    value.length <= 96 && /^[a-zA-Z0-9_.:/@+-]+$/.test(value);
  return Array.from(rows.values()).filter(row => {
    const ok = validKey(row.key) && (row.pon_key == null || validKey(row.pon_key));
    if (!ok) console.warn("Skipping invalid vendor SNMP item key", type);
    return ok;
  });
}
async function submit(olt, rows, timestamp) {
  // Bounded D1 requests; all chunks of one poll share a timestamp for idempotency.
  for (let i = 0; i < rows.length; i += 100) {
    await deliverSnmpBatch(endpoint, token, {
      device_id: olt.device_id, snmp_version: olt.snmp_version,
      source_timestamp: timestamp, readings: rows.slice(i, i + 100)
    });
  }
}
async function poll(olt,credential=null,collection) {
  if(collection&&!collection.discovery&&!collection.monitoring)return false;
  if (!Number.isSafeInteger(olt.device_id) || olt.device_id < 1 ||
      typeof olt.host !== "string" || !olt.host.trim() ||
      /[\\s/:@]/.test(olt.host)) {
    throw new Error("Invalid OLT device_id/host");
  }
  if (!olt.columns || (!Array.isArray(olt.columns.pon) && !Array.isArray(olt.columns.onu))) {
    throw new Error("Vendor-specific PON/ONU MIB columns not configured for device " + olt.device_id);
  }
  olt={...olt,workspace_timeout_ms:collection?.timeoutMs};
  const fields=columns=>collection?.monitoring===false?(columns||[]).filter(c=>["key","pon_key"].includes(c.field)):columns||[];
  const measured=await collectSnmpPaths(olt,olt.snmp_version,
    path=>sessionFor({...olt,host:path.host,port:path.port},credential),
    async session=>({pon:await sampleTable(session,"pon",fields(olt.columns.pon)),
      onu:await sampleTable(session,"onu",fields(olt.columns.onu))}),
    vb=>snmp.isVarbindError(vb));
  const {pon,onu}=measured.data;
  const known=collection?.discovery===false?new Set(collection.known??[]):null;
  const rows=[...pon,...onu].filter(row=>!known||known.has(row.type+":"+row.key));
    if (!rows.length) {
      console.warn("OLT " + olt.device_id + ": no measured PON/ONU values; not changing ERP status");
      return;
    }
    // Reject colliding normalized keys across the entire poll, before splitting.
    assertUniqueSnmpItemKeys(rows);
    await submit(olt, rows, new Date().toISOString());
    console.log(new Date().toISOString(), "OLT", olt.device_id, "PON", pon.length, "ONU", onu.length,
      "path", measured.mode, measured.index);
    return true;
}
do {
  const started = Date.now();
  for (const olt of config.olts) {
    if (!running) break;
    try {
      if(olt.oracle_sync!==undefined){
        const key=process.env.JUPITER_ORACLE_CONFIG_TOKEN||"";
        const sync=await pullOracleSnmpConfig(olt,"olt",key,{collectorEndpoint:config.endpoint});
        const ready=await verifyOracleSnmpConfig(sync,path=>sessionFor({...sync.device,host:path.host,port:path.port},sync.credential),vb=>snmp.isVarbindError(vb),key);
        if(ready&&running)await collectWithQueue(endpoint,sync.device,policy=>poll(sync.device,sync.credential,policy));
      }else await collectWithQueue(endpoint,olt,policy=>poll(olt,null,policy));
    }
    catch (error) { console.error(new Date().toISOString(), "OLT", olt.device_id, olt.oracle_sync!==undefined?"Oracle configuration/test or collection unavailable":String(error?.message || error)); }
  }
  if (running) await sleep(Math.max(0, interval * 1000 - (Date.now() - started)));
} while (running);
