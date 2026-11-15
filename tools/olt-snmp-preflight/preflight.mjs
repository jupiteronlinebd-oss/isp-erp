#!/usr/bin/env node
/**
 * One-target read-only OLT identity preflight. No SNMP SET, scans, or polling loops.
 * Secrets are read from ephemeral process environment, never printed.
 */
import snmp from "net-snmp";

const host = (process.env.OLT_HOST || "").trim();
const version = (process.env.OLT_SNMP_VERSION || "v2c").trim().toLowerCase();
const port = Number(process.env.OLT_SNMP_PORT || "161");
const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error("Missing required GitHub Actions secret: " + name);
  return value;
};
if (!host || host.length > 253 || !/^[a-zA-Z0-9.:-]+$/.test(host) || host.startsWith("-") || /\.\./.test(host)) {
  throw new Error("OLT_HOST must be one authorized management IPv4 address or DNS hostname; no URL or IP:port.");
}
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SNMP UDP port.");
if (!["v2c","v3"].includes(version)) throw new Error("SNMP version must be v2c or v3.");

const options = { port, retries: 1, timeout: 5000, transport: "udp4" };
let session;
try {
  if (version === "v2c") {
    session = snmp.createSession(host, required("OLT_SNMP_COMMUNITY"), { ...options, version: snmp.Version2c });
  } else {
    session = snmp.createV3Session(host, {
      name: required("OLT_SNMP_V3_USER"),
      level: snmp.SecurityLevel.authPriv,
      authProtocol: snmp.AuthProtocols.sha,
      authKey: required("OLT_SNMP_AUTH_KEY"),
      privProtocol: snmp.PrivProtocols.aes,
      privKey: required("OLT_SNMP_PRIV_KEY")
    }, options);
  }
  const oids = ["1.3.6.1.2.1.1.1.0","1.3.6.1.2.1.1.2.0","1.3.6.1.2.1.1.5.0"];
  const labels = ["sysDescr", "sysObjectID", "sysName"];
  const values = await new Promise((resolve, reject) => {
    session.get(oids, (error, result) => error ? reject(error) : resolve(result));
  });
  const readable = values.map((vb, i) => {
    if (snmp.isVarbindError(vb)) return null;
    const raw = Buffer.isBuffer(vb.value) ? vb.value.toString("utf8") : String(vb.value);
    const safe = raw.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, i === 0 ? 160 : 100);
    return labels[i] + ": " + safe;
  }).filter(Boolean);
  if (!readable.length) throw new Error("OLT returned no supported standard system MIB identity values.");
  console.log("PASS: one authorized read-only SNMP GET reached the OLT.");
  for (const line of readable) console.log(line);
  console.log("PON/ONU optical OIDs and power scaling still require model-specific MIB verification.");
} catch (error) {
  let message = String(error?.message || error);
  for (const secret of [process.env.OLT_SNMP_COMMUNITY,process.env.OLT_SNMP_AUTH_KEY,process.env.OLT_SNMP_PRIV_KEY]) {
    if (typeof secret === "string" && secret) message = message.split(secret).join("[REDACTED]");
  }
  console.error("FAIL: SNMP read-only identity test:", message);
  process.exitCode = 1;
} finally {
  try { session?.close(); } catch { /* no-op */ }
}
