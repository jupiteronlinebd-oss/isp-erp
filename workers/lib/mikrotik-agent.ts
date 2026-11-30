import {routerMaintenance} from "../../app/lib/router-maintenance.server";
import {claimAddressBinding,acknowledgeAddressBinding} from "../../app/lib/ipam-router-binding.server";
import {parseCollection,inventoryCollectionSql} from "../../app/lib/mikrotik-collection.server";
import { modesFor } from "../../app/lib/mikrotik-cascade.server";
import { recordBridgeObservations } from "../../app/lib/onu-bridge.server";
import { customerGraceSql } from "../../app/lib/customer-grace";
import { decryptPppoeSecret } from "../../app/lib/pppoe-secret.server";
import { recordRouterOltNeighbors } from "../../app/lib/olt-router-discovery.server";
import { recordNetworkDiscovery } from "../../app/lib/network-discovery.server";

type AgentIdentity = {
  routerId: number;
  name: string;
  isActive: number;
  connectionMode: string;
  tokenIsActive: number;
  profilesSyncedAt: string | null;
  pendingTokenHash?: string | null;
  collectionRaw?: string | null;
};

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function isGlobalIpv6Address(value: unknown): boolean {
  const address = String(value || "").trim().toLowerCase();
  if (!address || address.includes("/") || address.includes("%") || !address.includes(":")) return false;
  const halves = address.split("::");
  if (halves.length > 2) return false;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const groups = [...left, ...right];
  if (!groups.length || groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return false;
  if (halves.length === 1 ? groups.length !== 8 : groups.length >= 8) return false;
  const first = Number.parseInt(groups[0], 16);
  return first >= 0x2000 && first <= 0x3fff;
}

async function outboundEnabled(db:D1Database,routerId:number){
  return (await modesFor(db,routerId)).some(m=>m.mode_key==="outbound_agent" && m.enabled===1);
}

export function createMikrotikAgentToken(): string {
  return "josmt_" + toHex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hashMikrotikToken(token: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
}

export function dhakaDateString(): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function isExpired(expiry: unknown, today = dhakaDateString()): boolean {
  const value = String(expiry || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value < today;
}

function routerOsDurationToMilliseconds(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const clock = text.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.(\d+))?$/);
  if (clock) {
    const hours = Number(clock[1] || 0), minutes = Number(clock[2]), seconds = Number(clock[3]);
    const fraction = clock[4] ? Number(`0.${clock[4]}`) : 0;
    const milliseconds = ((hours * 60 + minutes) * 60 + seconds + fraction) * 1000;
    return Number.isFinite(milliseconds) && milliseconds >= 0 && milliseconds <= 60000 ? Math.round(milliseconds * 10) / 10 : null;
  }
  const unit = text.match(/^(\d+(?:\.\d+)?)(us|µs|μs|ms|s)$/i);
  if (!unit) return null;
  const amount = Number(unit[1]), suffix = unit[2].toLowerCase();
  const milliseconds = suffix === "s" ? amount * 1000 : suffix === "ms" ? amount : amount / 1000;
  return Number.isFinite(milliseconds) && milliseconds >= 0 && milliseconds <= 60000 ? Math.round(milliseconds * 10) / 10 : null;
}

// The journal migration is intentionally optional until the protected Oracle
// runtime is ready. Do not cache its absence or swallow database errors.
// Only fixed SQL identifiers are used; never interpolate caller input.
const ORACLE_LEGACY_QUEUE_FENCE = ` AND NOT EXISTS (
  SELECT 1 FROM mikrotik_oracle_command_attempts AS owner
  WHERE owner.command_id=mikrotik_agent_commands.id
    OR (owner.customer_id=mikrotik_agent_commands.customer_id
      AND (owner.outcome IS NULL OR owner.outcome='write_outcome_unconfirmed'))
)`;
async function legacyQueueFence(db:D1Database):Promise<string>{
  const journal=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mikrotik_oracle_command_attempts'").first<{name:string}>();
  return journal ? ORACLE_LEGACY_QUEUE_FENCE : "";
}

export async function enqueueMikrotikAgentCommand(db: D1Database, routerId: number, customerId: number, forcePassword = false): Promise<void> {
  // Avoid duplicate queue entries if staff requests the same state repeatedly
  // while the prior command is pending or waiting for a RouterOS ACK.
  await db.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,force_password,status)
    SELECT ?,?,'sync',?,'pending'
    WHERE EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE id=? AND connection_mode='router_agent' AND is_active=1)
      AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed'))`)
    .bind(routerId, customerId, forcePassword ? 1 : 0, routerId, routerId, customerId).run();
  if (forcePassword) {
    const fence=await legacyQueueFence(db);
    await db.prepare("UPDATE mikrotik_agent_commands SET force_password=1 WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed')"+fence)
      .bind(routerId, customerId).run();
  }
}

export async function runScheduledMikrotikAgentReconcile(env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }): Promise<void> {
  const routers = await env.DB.prepare(`SELECT r.id FROM erp_mikrotik_routers r
    JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1
    WHERE r.connection_mode='router_agent' AND r.is_active=1 ORDER BY r.id`).all<{ id: number }>();
  const today = dhakaDateString();
  for (const router of routers.results || []) {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO customer_mikrotik_service_desired(
        customer_id,desired_enabled,target_router_id,requested_by_staff_id,requested_at,sync_status,
        last_attempt_at,last_synced_at,last_router_reachable,last_error,manual_override)
        SELECT c.id,0,?,NULL,datetime('now'),'pending',NULL,NULL,NULL,'Automatically disabled after expiry date',0
        FROM customers c JOIN packages p ON p.id=c.package_id
        LEFT JOIN customer_mikrotik_service_desired d ON d.customer_id=c.id
        WHERE COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=? AND lower(COALESCE(c.protocol_type,''))='pppoe' AND c.archived_at IS NULL AND trim(COALESCE(c.username,''))<>''
          AND COALESCE(c.is_vip,0)=0
          AND COALESCE(${customerGraceSql},'')<? AND c.expire_date IS NOT NULL AND substr(c.expire_date,1,10)<>'' AND substr(c.expire_date,1,10)<?
          AND COALESCE(d.desired_enabled,1)<>0 AND COALESCE(d.manual_override,0)=0
        ON CONFLICT(customer_id) DO UPDATE SET desired_enabled=0,target_router_id=excluded.target_router_id,
          requested_by_staff_id=NULL,requested_at=datetime('now'),sync_status='pending',last_attempt_at=NULL,
          last_synced_at=NULL,last_router_reachable=NULL,last_error='Automatically disabled after expiry date',manual_override=0`)
        .bind(router.id, router.id, today,today),
      env.DB.prepare(`UPDATE customer_mikrotik_service_desired SET manual_override=0 WHERE manual_override=1
        AND EXISTS(SELECT 1 FROM customers c WHERE c.id=customer_mikrotik_service_desired.customer_id
          AND (c.expire_date IS NULL OR substr(c.expire_date,1,10)='' OR substr(c.expire_date,1,10)>=?))`).bind(today),
      env.DB.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
        SELECT ?,c.id,'sync','pending' FROM customers c JOIN packages p ON p.id=c.package_id
        WHERE COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=? AND lower(COALESCE(c.protocol_type,''))='pppoe' AND c.archived_at IS NULL AND trim(COALESCE(c.username,''))<>''`)
        .bind(router.id, router.id),
    ]);
  }
}

const routerAgentUnauthorizedHeaders = {
  "Cache-Control": "no-store",
  "WWW-Authenticate": 'Bearer realm="Jupiter ERP Router Agent"',
};

// Older production D1 instances can be missing optional columns from migrations
// 0135/0136. A missing optional feature must never take down all legacy agent
// heartbeats; do not suppress unrelated D1 failures or accept invalid tokens.
function missingOptionalAgentSchema(error: unknown, field: string): boolean {
  const message = String(error instanceof Error ? error.message : error).toLowerCase();
  return /no such (?:column|table)|has no column named/.test(message) && message.includes(field.toLowerCase());
}

export async function authenticateMikrotikAgentRequest(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }): Promise<AgentIdentity | null> {
  const match = (request.headers.get("Authorization") || "").match(/^Bearer\s+(josmt_[0-9a-f]{64})$/i);
  if (!match) return null;
  const hash = await hashMikrotikToken(match[1]);
  let stagedTokenAvailable = true;
  let row: any;
  try {
    row = await env.DB.prepare(`SELECT r.id AS routerId,r.name,r.is_active AS isActive,${inventoryCollectionSql} AS collectionRaw,
      r.connection_mode AS connectionMode,t.is_active AS tokenIsActive,t.profiles_synced_at AS profilesSyncedAt,
      t.token_hash AS currentTokenHash,t.pending_token_hash AS pendingTokenHash
      FROM mikrotik_router_agent_tokens t JOIN erp_mikrotik_routers r ON r.id=t.router_id WHERE t.token_hash=?`)
      .bind(hash).first<any>();
  } catch (error) {
    if (!missingOptionalAgentSchema(error, "pending_token_hash")) throw error;
    stagedTokenAvailable = false;
    // Only a matching active legacy token is accepted. Pending/staged keys are
    // never accepted until the corresponding schema migration is installed.
    row = await env.DB.prepare(`SELECT r.id AS routerId,r.name,r.is_active AS isActive,${inventoryCollectionSql} AS collectionRaw,
      r.connection_mode AS connectionMode,t.is_active AS tokenIsActive,t.profiles_synced_at AS profilesSyncedAt,
      t.token_hash AS currentTokenHash,NULL AS pendingTokenHash
      FROM mikrotik_router_agent_tokens t JOIN erp_mikrotik_routers r ON r.id=t.router_id WHERE t.token_hash=?`)
      .bind(hash).first<any>();
  }
  const pending = row ? String(row.pendingTokenHash || "") === hash : false;
  if (!row || (String(row.currentTokenHash) !== hash && !pending) || Number(row.isActive) !== 1 || Number(row.tokenIsActive) !== 1 || (row.connectionMode !== "router_agent" && !(await outboundEnabled(env.DB,row.routerId)))) {
    if (!stagedTokenAvailable) return null;
    const pendingRow = await env.DB.prepare(`SELECT r.id AS routerId,r.name,r.is_active AS isActive,${inventoryCollectionSql} AS collectionRaw,
      r.connection_mode AS connectionMode,t.is_active AS tokenIsActive,t.profiles_synced_at AS profilesSyncedAt,
      t.token_hash AS currentTokenHash,t.pending_token_hash AS pendingTokenHash
      FROM mikrotik_router_agent_tokens t JOIN erp_mikrotik_routers r ON r.id=t.router_id WHERE t.pending_token_hash=?`)
      .bind(hash).first<any>();
    if (!pendingRow || Number(pendingRow.isActive) !== 1 || Number(pendingRow.tokenIsActive) !== 1 || (pendingRow.connectionMode !== "router_agent" && !(await outboundEnabled(env.DB,pendingRow.routerId)))) return null;
    return { ...pendingRow, routerId: Number(pendingRow.routerId), matchedPendingToken: true } as AgentIdentity;
  }
  return { ...row, routerId: Number(row.routerId) };
}

/** Separate optional discovery endpoint; authentication is identical to /poll. */
export async function handleMikrotikAgentDiscovery(request:Request,env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }):Promise<Response>{
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))
   return Response.json({success:false,error:"JSON required"},{status:415});
 const identity=await authenticateMikrotikAgentRequest(request,env);
 if(!identity)return Response.json({success:false,error:"Invalid or inactive Router Agent token"},{status:401});
 if(!parseCollection(identity.collectionRaw).discovery)return Response.json({success:true,paused:true,accepted:0});
 if(Number(request.headers.get("Content-Length")||0)>64000)
   return Response.json({success:false,error:"Discovery batch too large"},{status:413});
 const raw=await request.text();
 if(raw.length>64000)return Response.json({success:false,error:"Discovery batch too large"},{status:413});
 let body:unknown;
 try{body=JSON.parse(raw);}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 if(!body||typeof body!=="object"||Array.isArray(body)||!Array.isArray((body as any).records)||(body as any).records.length>128||((body as any).pppoe_bridge!==undefined&&(!Array.isArray((body as any).pppoe_bridge)||(body as any).pppoe_bridge.length>40)))
   return Response.json({success:false,error:"Expected <=128 candidates and <=40 PPPoE bridge observations"},{status:400});
 const result=await recordNetworkDiscovery(env.DB,identity.routerId,(body as any).records);
 if(Array.isArray((body as any).pppoe_bridge)){
   const neighbors=(body as any).records.filter((row:any)=>row?.source==="lldp_mndp");
   await recordRouterOltNeighbors(env.DB,identity.routerId,neighbors);
 }
 const accepted=await recordBridgeObservations(env.DB,identity.routerId,(body as any).pppoe_bridge||[]);
 return Response.json({success:true,...result,accepted_pppoe_bridge:accepted},{headers:{"Cache-Control":"no-store"}});

}

export async function handleMikrotikAgentPoll(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }): Promise<Response> {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required." }, { status: 415 });
  }
  const identity = await authenticateMikrotikAgentRequest(request, env);
  if (!identity) return Response.json({ success: false, error: "Invalid or disabled router agent token." }, { status: 401, headers: routerAgentUnauthorizedHeaders });
  let body: any;
  try { body = await request.json(); } catch { return Response.json({ success: false, error: "Invalid JSON." }, { status: 400 }); }
  const role=body?.agent_role;
  if(role!==undefined&&role!=="pppoe"&&role!=="monitor")return Response.json({success:false,error:"Invalid agent role"},{status:400});
  const controlOnly=role==="pppoe",monitorOnly=role==="monitor";
  const version = String(body?.agent_version || "").slice(0, 40) || "unknown";
  // RouterOS 1.17 can keep an existing PPPoE profile while applying
  // ON/OFF; unsupported old agents must still fail closed on a warning.
  const agentVersion = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
  const supportsProfileWarning = agentVersion !== null &&
    (Number(agentVersion[1]) > 1 || (Number(agentVersion[1]) === 1 && Number(agentVersion[2]) >= 4));
  if(!monitorOnly){
  const requestToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const requestHash = await hashMikrotikToken(requestToken);
  if (String((identity as any).pendingTokenHash || "") === requestHash) {
    await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET token_hash=pending_token_hash,pending_token_hash=NULL,created_at=datetime('now'),accounting_last_requested_at=NULL WHERE router_id=? AND pending_token_hash=?").bind(identity.routerId,requestHash).run();
  }
  // A fast command-only poll does not need two D1 heartbeat writes every time.
  const heartbeatGate=controlOnly?" AND (last_seen_at IS NULL OR last_seen_at<=datetime('now','-30 seconds') OR agent_version IS NOT ?)":"";
  const routerPollStatusSql = "UPDATE erp_mikrotik_routers SET last_test_at=datetime('now'),last_test_status='connected',last_test_message='RouterOS outbound agent connected',updated_at=datetime('now') WHERE id=?"+(controlOnly?" AND (last_test_at IS NULL OR last_test_at<=datetime('now','-30 seconds') OR last_test_status!='connected')":"");
  try {
    await env.DB.batch([
      env.DB.prepare(`UPDATE mikrotik_router_agent_tokens SET
        online_since_at=CASE WHEN last_seen_at IS NULL OR last_seen_at<=datetime('now','-120 seconds') THEN datetime('now') ELSE COALESCE(online_since_at,last_seen_at) END,
        last_seen_at=datetime('now'),agent_version=? WHERE router_id=?`+heartbeatGate).bind(version, identity.routerId,...(controlOnly?[version]:[])),
      env.DB.prepare(routerPollStatusSql).bind(identity.routerId),
    ]);
  } catch (error) {
    if (!missingOptionalAgentSchema(error, "online_since_at")) throw error;
    // Optional uptime metadata is not in every production D1 schema.
    // An authenticated poll must still persist the real heartbeat and agent
    // version. Keep the router status update identical and never fake liveness.
    await env.DB.batch([
      env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now'),agent_version=? WHERE router_id=?"+heartbeatGate)
        .bind(version, identity.routerId,...(controlOnly?[version]:[])),
      env.DB.prepare(routerPollStatusSql).bind(identity.routerId),
    ]);
    console.warn("Router Agent optional online_since_at missing; heartbeat persisted without uptime metadata", { routerId: identity.routerId });
  }


  }
  // Read-only RouterOS neighbor discovery. Optional to preserve legacy agent
  // behavior: absence of a new migration or invalid neighbor inventory never
  // prevents PPPoE reconciliation or command acknowledgements.
  const collection=parseCollection(identity.collectionRaw);
  if(!controlOnly&&!monitorOnly&&collection.discovery&&Array.isArray(body?.olt_neighbors)){
    try{await recordRouterOltNeighbors(env.DB,identity.routerId,body.olt_neighbors);}
    catch(error){console.warn("Optional OLT router discovery skipped",error instanceof Error?error.message:"Unavailable");}
  }

  // Legacy agents retain their active-session behavior. Split agents send
  // complete snapshots only from the independent read-only monitor.
  if (!controlOnly && (!monitorOnly || collection.monitoring) && Array.isArray(body?.active_sessions) && body.active_sessions.length <= 10000) {
    const active = new Map<string, string | null>();
    for (const row of body.active_sessions) {
      const username = String(typeof row === "string" ? row : row?.name || row?.username || "").trim().toLowerCase().slice(0, 128);
      if (!username) continue;
      active.set(username, typeof row === "string" ? null : String(row?.["session-id"] || row?.session_id || "").trim().slice(0, 128) || null);
    }
    const mapped = await env.DB.prepare(`SELECT c.id,c.username
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      WHERE COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=?
        AND lower(COALESCE(c.protocol_type,''))='pppoe' AND c.archived_at IS NULL
        AND trim(COALESCE(c.username,''))<>'' ORDER BY c.id`).bind(identity.routerId).all<any>();
    const usernameCounts = new Map<string, number>();
    for (const row of mapped.results || []) {
      const key = String(row.username || "").trim().toLowerCase();
      usernameCounts.set(key, (usernameCounts.get(key) || 0) + 1);
    }
    // Keep the verified online transition separate from the poll timestamp.
    // Preserve the first observed online time while the same PPPoE session
    // remains online; reset only on an offline->online transition, a missing
    // session start, an observation gap, or a verified session-ID change.
    const connectionStateSql = `INSERT INTO customer_connection_state(
        customer_id,connection_status,status_source,offline_since,last_online_at,last_checked_at,last_session_id,updated_at,online_since)
      VALUES(?,?,'mikrotik',CASE WHEN ?='offline' THEN datetime('now') ELSE NULL END,
        CASE WHEN ?='online' THEN datetime('now') ELSE NULL END,datetime('now'),?,datetime('now'),
        CASE WHEN ?='online' THEN datetime('now') ELSE NULL END)
      ON CONFLICT(customer_id) DO UPDATE SET connection_status=excluded.connection_status,status_source='mikrotik',
        offline_since=CASE WHEN excluded.connection_status='online' THEN NULL
          WHEN excluded.connection_status='offline' AND customer_connection_state.connection_status='offline'
            AND customer_connection_state.offline_since IS NOT NULL THEN customer_connection_state.offline_since
          WHEN excluded.connection_status='offline' THEN datetime('now') ELSE customer_connection_state.offline_since END,
        last_online_at=CASE WHEN excluded.connection_status='online' THEN datetime('now') ELSE customer_connection_state.last_online_at END,
        last_checked_at=datetime('now'),last_session_id=excluded.last_session_id,updated_at=datetime('now'),
        online_since=CASE
          WHEN excluded.connection_status!='online' THEN NULL
          WHEN customer_connection_state.connection_status!='online'
            OR customer_connection_state.online_since IS NULL
            OR customer_connection_state.last_checked_at IS NULL
            OR customer_connection_state.last_checked_at<datetime('now','-5 minutes')
            OR (excluded.last_session_id IS NOT NULL AND customer_connection_state.last_session_id IS NOT NULL
              AND excluded.last_session_id!=customer_connection_state.last_session_id) THEN datetime('now')
          ELSE customer_connection_state.online_since END`;
    // Older D1 installations lack the additive online_since migration. Never
    // drop the authenticated client-status poll because of this optional field.
    const legacyConnectionStateSql = `INSERT INTO customer_connection_state(
        customer_id,connection_status,status_source,offline_since,last_online_at,last_checked_at,last_session_id,updated_at)
      VALUES(?,?,'mikrotik',CASE WHEN ?='offline' THEN datetime('now') ELSE NULL END,
        CASE WHEN ?='online' THEN datetime('now') ELSE NULL END,datetime('now'),?,datetime('now'))
      ON CONFLICT(customer_id) DO UPDATE SET connection_status=excluded.connection_status,status_source='mikrotik',
        offline_since=CASE WHEN excluded.connection_status='online' THEN NULL
          WHEN excluded.connection_status='offline' AND customer_connection_state.connection_status='offline'
            AND customer_connection_state.offline_since IS NOT NULL THEN customer_connection_state.offline_since
          WHEN excluded.connection_status='offline' THEN datetime('now') ELSE customer_connection_state.offline_since END,
        last_online_at=CASE WHEN excluded.connection_status='online' THEN datetime('now') ELSE customer_connection_state.last_online_at END,
        last_checked_at=datetime('now'),last_session_id=excluded.last_session_id,updated_at=datetime('now')`;
    const observations: { customerId: number; status: string; sessionId: string | null }[] = [];
    for (const row of mapped.results || []) {
      const username = String(row.username || "").trim(), key = username.toLowerCase();
      const status = usernameCounts.get(key) === 1 ? (active.has(key) ? "online" : "offline") : "unknown";
      const sessionId = status === "online" ? active.get(key) || null : null;
      observations.push({ customerId: Number(row.id), status, sessionId });
    }
    let hasOnlineSince = true;
    for (let i = 0; i < observations.length; i += 100) {
      const batch = observations.slice(i, i + 100);
      const statements = (modern: boolean) => batch.map(row =>
        env.DB.prepare(modern ? connectionStateSql : legacyConnectionStateSql)
          .bind(row.customerId, row.status, row.status, row.status, row.sessionId,
            ...(modern ? [row.status] : [])));
      if (!hasOnlineSince) {
        await env.DB.batch(statements(false));
        continue;
      }
      try {
        await env.DB.batch(statements(true));
      } catch (error) {
        if (!missingOptionalAgentSchema(error, "online_since")) throw error;
        hasOnlineSince = false;
        await env.DB.batch(statements(false));
        console.warn("Optional client online_since unavailable; preserving verified client status without a timer", { routerId: identity.routerId });
      }
    }
  }

  // Missing profile lists mean this poll was compacted to stay below RouterOS
  // Fetch's 64 KiB request-data limit. Preserve the last known router profiles.
  const rawProfiles = !monitorOnly && Array.isArray(body?.profiles) && (!controlOnly||body.profiles.length>0) ? body.profiles : null;
  const profileSyncTime = identity.profilesSyncedAt ? Date.parse(identity.profilesSyncedAt.replace(" ", "T") + "Z") : 0;
  if (rawProfiles && rawProfiles.length <= 500 && profileSyncTime < Date.now() - 5 * 60 * 1000) {
    const profiles = rawProfiles.map((row: any) => ({
      name: String(row?.name || "").trim().slice(0, 128),
      rate: String(row?.["rate-limit"] || row?.rate_limit || "").trim().slice(0, 128),
      local: String(row?.["local-address"] || row?.local_address || "").trim().slice(0, 64),
      remote: String(row?.["remote-address"] || row?.remote_address || "").trim().slice(0, 64),
    })).filter((row: any) => row.name);
    if (controlOnly) {
      // A split-agent snapshot must be complete and unambiguous. Never clear
      // the last verified profile cache for malformed/duplicate names.
      if (rawProfiles.every((row: any) => typeof row?.name === "string" && row.name.trim().length > 0 && row.name.trim().length <= 128) &&
          profiles.length === rawProfiles.length && new Set(profiles.map((p: {name:string}) => p.name)).size === profiles.length) {
        // D1 batch is atomic. Use one JSON-backed insert, rather than
        // deleting the cache and committing a series of 100-row batches.
        await env.DB.batch([
          env.DB.prepare("DELETE FROM mikrotik_ppp_profiles WHERE router_id=?").bind(identity.routerId),
          env.DB.prepare(`INSERT OR REPLACE INTO mikrotik_ppp_profiles
            (router_id,profile_name,rate_limit,local_address,remote_address,last_synced_at)
            SELECT ?,json_extract(value,'$.name'),NULLIF(json_extract(value,'$.rate'),''),
              NULLIF(json_extract(value,'$.local'),''),NULLIF(json_extract(value,'$.remote'),''),datetime('now')
            FROM json_each(?)`).bind(identity.routerId, JSON.stringify(profiles)),
          env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET profiles_synced_at=datetime('now') WHERE router_id=?").bind(identity.routerId),
        ]);
      }
    } else {
      const statements: any[] = [env.DB.prepare("DELETE FROM mikrotik_ppp_profiles WHERE router_id=?").bind(identity.routerId)];
      for (const profile of profiles) statements.push(env.DB.prepare(`INSERT OR REPLACE INTO mikrotik_ppp_profiles
        (router_id,profile_name,rate_limit,local_address,remote_address,last_synced_at) VALUES(?,?,?,?,?,datetime('now'))`)
        .bind(identity.routerId, profile.name, profile.rate || null, profile.local || null, profile.remote || null));
      for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));
      await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET profiles_synced_at=datetime('now') WHERE router_id=?").bind(identity.routerId).run();
    }
  }

  // Recover only commands previously rejected because the backend failed to
  // recognise this agent's profile-warning support. Do not replay unrelated
  // router failures, overwrite current desired states, or touch credentials.
  // Each restored command is still validated against current customer mapping
  // and its current desired ON/OFF state before being sent to RouterOS.
  // D1 limits LIKE/GLOB patterns to 50 bytes. Match the same ASCII
  // case-insensitive prefixes literally instead; retain router/status scope.
  // Only the latest command for a customer can recover, and only when no
  // command is already open. This preserves the partial unique queue index
  // and avoids reopening stale work superseded by a newer command.
  // Preserve legacy recovery only. Split-role profile refresh must never
  // reopen historical failed commands without operator-approved retry.
  // Preserve the current main maintenance pause for both command delivery and legacy recovery.
  // Monitor polls must not read or modify command-control state.
  const maintenancePaused=!monitorOnly && Boolean((await routerMaintenance(env.DB,identity.routerId)).paused);
  const legacyFence=monitorOnly?"":await legacyQueueFence(env.DB);
  if (!monitorOnly && !controlOnly && !maintenancePaused && supportsProfileWarning) {
    await env.DB.prepare(`UPDATE mikrotik_agent_commands
      SET status='pending',claimed_at=NULL,completed_at=NULL,last_error=NULL
      WHERE router_id=? AND status='failed' AND
        (instr(lower(last_error),'selected pppoe profile is not in the latest profile sync')=1
         OR instr(lower(last_error),'no mikrotik pppoe profile is mapped to this client')=1)
        AND NOT EXISTS (
          SELECT 1 FROM mikrotik_agent_commands AS other
          WHERE other.router_id=mikrotik_agent_commands.router_id
            AND other.customer_id=mikrotik_agent_commands.customer_id
            AND (other.status IN ('pending','claimed') OR other.id>mikrotik_agent_commands.id)
        )${legacyFence}`)
      .bind(identity.routerId).run();
  }

  // Keep acknowledgements unambiguous: the RouterOS agent must confirm each
  // requested secret change before the next queued command is sent.
  const savedModes=monitorOnly?[]:await modesFor(env.DB,identity.routerId);
  const deliver=!monitorOnly&&!maintenancePaused&&(!savedModes.length || savedModes.some(m=>m.mode_key==="outbound_agent" && m.enabled===1));
  const pending = !deliver?{results:[]}:await env.DB.prepare(`SELECT id,customer_id,force_password FROM mikrotik_agent_commands
    WHERE router_id=? AND (status='pending' OR (status='claimed' AND claimed_at<=datetime('now','-2 minutes')))
    ${legacyFence} ORDER BY id LIMIT 1`).bind(identity.routerId).all<any>();
  const commands: any[] = [];
  for (const queued of pending.results || []) {
    const claim = await env.DB.prepare(`UPDATE mikrotik_agent_commands SET status='claimed',claimed_at=datetime('now'),
      attempt_count=attempt_count+1 WHERE id=? AND router_id=? AND
      (status='pending' OR (status='claimed' AND claimed_at<=datetime('now','-2 minutes')))${legacyFence}`)
      .bind(queued.id, identity.routerId).run();
    if (Number(claim.meta?.changes || 0) !== 1) continue;
    const customer = await env.DB.prepare(`SELECT c.id,c.username,c.pppoe_secret_ciphertext,c.status,c.billing_status,c.is_vip,c.expire_date,${customerGraceSql} AS grace_until,c.mikrotik_profile,c.protocol_type,
      COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS mikrotik_router_id,p.mikrotik_router_id AS package_router_id,p.mikrotik_profile_name,d.desired_enabled,d.manual_override,d.last_error AS desired_reason,
      ctrl.desired_state AS control_desired_state,ctrl.version AS control_version,ctrl.requested_pppoe_username AS control_username,ctrl.requested_by_staff_id AS control_actor
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      LEFT JOIN customer_mikrotik_service_desired d ON d.customer_id=c.id
      LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
      WHERE c.id=? AND c.archived_at IS NULL`).bind(queued.customer_id).first<any>();
    if (!customer || Number(customer.mikrotik_router_id) !== identity.routerId) {
      await env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error='Customer no longer maps to this router.' WHERE id=?").bind(queued.id).run();
      continue;
    }
    if (String(customer.protocol_type || "").trim().toLowerCase() !== "pppoe") {
      await env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error='Only PPPoE clients can be synchronized by this agent.' WHERE id=?").bind(queued.id).run();
      continue;
    }
    // Automated OFF must be revalidated at delivery. A payment, extension,
    // manual disable of the schedule, or changed billing state cancels stale
    // queued OFF before any RouterOS command is sent.
    const automaticOff=Number(customer.control_version)>0 &&
      customer.control_desired_state==="off" &&
      customer.control_actor==null &&
      String(customer.control_username||"").trim()===String(customer.username||"").trim();
    if(automaticOff){
      let authorized=false;
      try{
        const preferences=await env.DB.prepare(
          "SELECT key,value FROM settings WHERE key IN ('auto_off_enabled','auto_off_grace_days')"
        ).all<{key:string;value:string}>();
        const values=Object.fromEntries((preferences.results||[]).map(row=>[row.key,row.value]));
        const grace=Number(values.auto_off_grace_days);
        const days=Number.isSafeInteger(grace)&&grace>=0&&grace<=90?grace:7;
        const today=dhakaDateString();
        const cutoff=new Date(Date.parse(today+"T00:00:00Z")-days*86400000).toISOString().slice(0,10);
        const outstanding=await env.DB.prepare(
          "SELECT 1 AS unpaid FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN ('unpaid','overdue','partial') AND substr(coalesce(i.due_date,''),1,10)<? AND i.amount>COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0) LIMIT 1"
        ).bind(customer.id,today).first();
        authorized=values.auto_off_enabled==="true" &&
          String(customer.status||"").toLowerCase()==="active" &&
          String(customer.billing_status||"").toLowerCase()==="active" &&
          Number(customer.is_vip||0)===0 &&
          /^\d{4}-\d{2}-\d{2}$/.test(String(customer.expire_date||"").slice(0,10)) &&
          String(customer.expire_date||"").slice(0,10)<=cutoff &&
          String(customer.grace_until||"")<today && !!outstanding;
      }catch(error){
        console.error("Auto OFF eligibility recheck failed; command blocked",{
          customerId:customer.id,message:error instanceof Error?error.message:String(error)
        });
      }
      if(!authorized){
        await env.DB.batch([
          env.DB.prepare("UPDATE customer_connection_control SET requested_pppoe_username=NULL,sync_state='failed',last_error='Auto OFF cancelled: no longer eligible' WHERE customer_id=? AND version=? AND desired_state='off' AND requested_by_staff_id IS NULL")
            .bind(customer.id,customer.control_version),
          env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error='Auto OFF cancelled: no longer eligible' WHERE id=?")
            .bind(queued.id),
        ]);
        continue;
      }
    }
    const username = String(customer.username || "").trim();
    const packageProfile = Number(customer.package_router_id) === Number(customer.mikrotik_router_id) ? customer.mikrotik_profile_name : "";
    let profile = String(customer.mikrotik_profile || packageProfile || "").trim();
    if (!username) {
      await env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error='PPPoE username is missing.' WHERE id=?").bind(queued.id).run();
      continue;
    }
    let profileWarning = "";
    if (profile) {
      const syncedProfile = await env.DB.prepare("SELECT 1 AS ok FROM mikrotik_ppp_profiles WHERE router_id=? AND profile_name=?")
        .bind(identity.routerId, profile).first();
      if (!syncedProfile) {
        profile = "";
        profileWarning = "Selected PPPoE profile is not in the latest profile sync from this router; service state will be applied while keeping the current router profile.";
      }
    } else {
      profileWarning = "No MikroTik PPPoE profile is mapped to this client or its package; service state will be applied while keeping the current router profile.";
    }
    if (profileWarning && !supportsProfileWarning) {
      await env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error=? WHERE id=?")
        .bind(profileWarning, queued.id).run();
      continue;
    }
    const storedEnabled = customer.desired_enabled == null ? String(customer.status || "").toLowerCase() === "active" : Number(customer.desired_enabled) === 1;
    // The Client List's versioned ON/OFF switch is the explicit operator intent.
    // It supersedes the legacy agent desired-state row and never changes billing.
    // The username must still be identical to the original request to prevent
    // a stale command from being applied to a renamed PPPoE account.
    const controlVersion = Number(customer.control_version);
    const controlValid = Number.isSafeInteger(controlVersion) && controlVersion > 0 &&
      String(customer.control_username || "").trim() === username &&
      ["on", "off"].includes(String(customer.control_desired_state || ""));
    if(!controlValid && !storedEnabled && !customer.manual_override && customer.desired_reason==="Automatically disabled after expiry date" &&
      (Number(customer.is_vip||0)!==0||String(customer.grace_until||"")>=dhakaDateString())){
      await env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error='Automatic disconnection blocked: VIP or customer grace protection active' WHERE id=?").bind(queued.id).run();
      continue;
    }
    const enabled = controlValid
      ? customer.control_desired_state === "on"
      : storedEnabled; // Only the administrator's scheduled Auto OFF can queue expiry-driven disconnections.
    let password: string | null = null;
    // Disabling an existing RouterOS PPP secret does not need its password.
    // Avoid making OFF dependent on an old/mismatched encryption key.
    // Preserve auto-provisioning for ON/new secrets by decrypting when possible.
    // Explicit password rotation MUST fail closed if decryption is unavailable.
    const forcePassword = Number(queued.force_password) === 1;
    if (customer.pppoe_secret_ciphertext && (enabled || forcePassword)) {
      try {
        password = await decryptPppoeSecret(String(customer.pppoe_secret_ciphertext), env.PPPOE_ENCRYPTION_KEY);
      } catch (error) {
        if (forcePassword) {
          await env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error=? WHERE id=?")
            .bind(error instanceof Error ? error.message : "PPPoE password could not be decrypted.", queued.id).run();
          continue;
        }
        // An existing secret can be enabled without changing its password.
        // If the secret is missing, RouterOS refuses to create it without a
        // password; this failure is surfaced in the agent ACK.
        console.warn("PPPoE credential could not be decrypted for state sync; existing RouterOS secret may still be updated",
          { routerId: identity.routerId, customerId: Number(customer.id) });
      }
    }
    commands.push({ id: Number(queued.id), customer_id: Number(customer.id), username, password: password || "", service: "pppoe", profile, profile_warning: profileWarning, enabled, force_password: forcePassword, control_version: controlValid ? controlVersion : null });
  }
  if(controlOnly)return Response.json({success:true,router_id:identity.routerId,agent_role:"pppoe",commands},{headers:{"Cache-Control":"no-store"}});
  let accountingRows: { results?: any[] } = { results: [] };
  try {
    accountingRows = await env.DB.prepare(`SELECT r.id AS network_router_id,s.accounting_enabled,s.session_enabled,s.usage_enabled,
        COALESCE(s.sampling_interval_seconds,60) AS sampling_interval_seconds,t.accounting_last_requested_at
      FROM network_ingest_routers r JOIN btrc_accounting_router_settings s ON s.router_id=r.id
      JOIN mikrotik_router_agent_tokens t ON t.router_id=r.mikrotik_router_id
      WHERE r.mikrotik_router_id=? AND r.is_active=1 ORDER BY r.id`).bind(identity.routerId).all<any>();
  } catch (error) {
    if (!["btrc_accounting_router_settings", "accounting_last_requested_at", "sampling_interval_seconds"]
      .some(field => missingOptionalAgentSchema(error, field))) throw error;
    // Fail closed for accounting only. PPPoE poll and heartbeat stay available.
    console.warn("Optional Router Agent accounting unavailable: D1 migration required", { routerId: identity.routerId });
  }
  const accountingRow = accountingRows.results?.length === 1 ? accountingRows.results[0] : null;
  const accountingEnabled = Boolean(accountingRow && Number(accountingRow.accounting_enabled) === 1 &&
    (Number(accountingRow.session_enabled) === 1 || Number(accountingRow.usage_enabled) === 1));
  const intervalSeconds = Math.max(30, Number(accountingRow?.sampling_interval_seconds) || 60);
  const lastRequestedRaw = String(accountingRow?.accounting_last_requested_at || "");
  const lastRequestedMs = lastRequestedRaw ? Date.parse(lastRequestedRaw.replace(" ", "T") + "Z") : 0;
  const accountingDue = accountingEnabled && (!Number.isFinite(lastRequestedMs) || !lastRequestedMs || Date.now() - lastRequestedMs >= intervalSeconds * 1000);
  if (accountingDue && accountingRow) {
    await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET accounting_last_requested_at=datetime('now') WHERE router_id=?")
      .bind(identity.routerId).run();
  }
  if(monitorOnly)return Response.json({success:true,router_id:identity.routerId,agent_role:"monitor",
    server_timestamp:new Date().toISOString(),accounting_due:accountingDue?"true":"false",
    accounting_endpoint:accountingEnabled?new URL("/api/mikrotik/agent/accounting",request.url).toString():null},
    {headers:{"Cache-Control":"no-store"}});
  const telemetryRouters = await env.DB.prepare(`SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1 ORDER BY id`)
    .bind(identity.routerId).all<any>();
  const telemetryRouter = telemetryRouters.results?.length === 1 ? telemetryRouters.results[0] : null;
  let pingState: any = null;
  let pingPacingAvailable = Boolean(telemetryRouter);
  if (telemetryRouter) {
    try {
      pingState = await env.DB.prepare("SELECT ping_last_requested_at FROM mikrotik_router_agent_tokens WHERE router_id=?")
        .bind(identity.routerId).first<any>();
    } catch (error) {
      if (!missingOptionalAgentSchema(error, "ping_last_requested_at")) throw error;
      // Avoid unpaced pings until migration 0136 is installed.
      pingPacingAvailable = false;
      console.warn("Optional Router Agent ping pacing unavailable: D1 migration required", { routerId: identity.routerId });
    }
  }
  const lastPingRaw = String(pingState?.ping_last_requested_at || "");
  const lastPingMs = lastPingRaw ? Date.parse(lastPingRaw.replace(" ", "T") + "Z") : 0;
  const pingDue = Boolean(collection.ping && pingPacingAvailable && (!Number.isFinite(lastPingMs) || !lastPingMs || Date.now() - lastPingMs >= 30_000));
  if (pingDue) await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET ping_last_requested_at=datetime('now') WHERE router_id=?")
    .bind(identity.routerId).run();
  const builtinPingTargets = [
    { target_key: "google", name: "Google", address: "google.com" },
    { target_key: "facebook", name: "Facebook", address: "facebook.com" },
    { target_key: "youtube", name: "YouTube", address: "youtube.com" },
    { target_key: "whatsapp", name: "WhatsApp", address: "whatsapp.com" },
    { target_key: "imo", name: "IMO", address: "imo.im" },
    { target_key: "cloudflare", name: "Cloudflare", address: "cloudflare.com" },
  ];
  let customPingTargets: { results?: any[] } = { results: [] };
  if (telemetryRouter && collection.ping) {
    try {
      customPingTargets = await env.DB.prepare(`SELECT target_key,name,address FROM network_ping_targets
        WHERE is_enabled=1 ORDER BY id ASC LIMIT 12`).all<any>();
    } catch (error) {
      if (!missingOptionalAgentSchema(error, "network_ping_targets")) throw error;
      // Built-in targets remain available, without changing router settings.
      console.warn("Optional custom ping targets unavailable: D1 migration required", { routerId: identity.routerId });
    }
  }
  let ipamBinding=null;
  if(deliver&&!commands.length&&body?.ipam_binding_version===1){
    try{ipamBinding=await claimAddressBinding(env.DB,identity.routerId);}catch(error){console.error("Optional IPAM command unavailable",error);}
  }
  const telemetryTargets = [...builtinPingTargets, ...(customPingTargets.results || [])].slice(0, 18);
  return Response.json({ success: true, router_id: identity.routerId, server_date: dhakaDateString(),
    server_timestamp: new Date().toISOString(), commands, ipam_binding:ipamBinding,
    accounting_endpoint: accountingEnabled ? new URL("/api/mikrotik/agent/accounting", request.url).toString() : null,
    accounting_due: accountingDue ? "true" : "false", accounting_interval_seconds: intervalSeconds,
    accounting_sessions_enabled: Number(accountingRow?.session_enabled) === 1,
    accounting_usage_enabled: Number(accountingRow?.usage_enabled) === 1,
    telemetry_endpoint: telemetryRouter ? new URL(`/api/network-ingest/${telemetryRouter.id}`, request.url).toString() : null,
    telemetry_enabled: telemetryRouter ? "true" : "false", ping_due: pingDue ? "true" : "false",
    collection, telemetry_targets: collection.ping ? telemetryTargets : []
  }, { headers: { "Cache-Control": "no-store" } });
}

function parseRouterOsUptimeSeconds(value: unknown): number | null {
  const raw = String(value ?? "").trim().toLowerCase();
  const match = raw.match(/^(?:(\d+)w)?(?:(\d+)d)?(?:(\d+):)?(\d+):(\d{2})(?:\.(\d+))?$/);
  if (!match) return null;
  const weeks = Number(match[1] || 0), days = Number(match[2] || 0), hours = Number(match[3] || 0);
  const minutes = Number(match[4] || 0), seconds = Number(match[5] || 0);
  const total = weeks * 604800 + days * 86400 + hours * 3600 + minutes * 60 + seconds;
  return Number.isSafeInteger(total) && total >= 0 && total <= 315576000 ? total : null;
}


export async function handleMikrotikAgentPing(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405, headers });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json"))
    return Response.json({ success: false, error: "JSON request body required." }, { status: 415, headers });
  const identity = await authenticateMikrotikAgentRequest(request, env);
  if (!identity) return Response.json({ success: false, error: "Invalid or disabled router agent token." }, { status: 401, headers: routerAgentUnauthorizedHeaders });
  if(!parseCollection(identity.collectionRaw).ping)return Response.json({success:true,paused:true,accepted:0},{headers});
  let raw = "", body: any;
  try {
    raw = await request.text();
    if (raw.length > 12000) return Response.json({ success: false, error: "Ping batch exceeds 12 KiB." }, { status: 413, headers });
    body = JSON.parse(raw);
  } catch { return Response.json({ success: false, error: "Invalid ping JSON." }, { status: 400, headers }); }
  const timestamp = String(body?.timestamp || "").trim(), timestampMs = Date.parse(timestamp), samples = body?.samples;
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > 180000 ||
      !Array.isArray(samples) || samples.length < 1 || samples.length > 6)
    return Response.json({ success: false, error: "Invalid ping timestamp or sample count." }, { status: 400, headers });
  const telemetryRouters = await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1 ORDER BY id LIMIT 2").bind(identity.routerId).all<any>();
  if ((telemetryRouters.results || []).length !== 1)
    return Response.json({ success: false, error: "Router must map to exactly one active telemetry registration." }, { status: 409, headers });
  const telemetryRouterId = Number(telemetryRouters.results[0].id);
  const allowed: Record<string, { label: string; address: string }> = {
    google: { label: "Google", address: "google.com" }, facebook: { label: "Facebook", address: "facebook.com" },
    youtube: { label: "YouTube", address: "youtube.com" }, whatsapp: { label: "WhatsApp", address: "whatsapp.com" },
    imo: { label: "IMO", address: "imo.im" }, cloudflare: { label: "Cloudflare", address: "cloudflare.com" }
  };
  const seen = new Set<string>(), statements: any[] = [];
  for (const sample of samples) {
    const targetKey = String(sample?.target_key || "").trim().toLowerCase(), target = allowed[targetKey];
    const status = String(sample?.status || "").trim().toLowerCase(), loss = Number(sample?.packet_loss);
    const sent = Number(sample?.sent), received = Number(sample?.received);
    const address = String(sample?.target_address || "").trim().toLowerCase(), eventId = String(sample?.event_id || "").trim();
    if (!target || address !== target.address || !["online", "offline"].includes(status) ||
        !Number.isFinite(loss) || loss < 0 || loss > 100 || sent !== 3 ||
        !Number.isInteger(received) || received < 0 || received > 3 ||
        status !== (received > 0 ? "online" : "offline") || !/^[A-Za-z0-9._:-]{8,100}$/.test(eventId) || seen.has(targetKey))
      return Response.json({ success: false, error: "Invalid or duplicate ping result." }, { status: 400, headers });
    seen.add(targetKey);
    statements.push(env.DB.prepare(`INSERT OR IGNORE INTO network_router_ping_samples
      (router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp)
      VALUES(?,?,?,?,?,?,NULL,?,?)`).bind(telemetryRouterId,eventId,targetKey,target.label,target.address,status,loss,timestamp));
  }
  const results = await env.DB.batch(statements);
  const accepted = results.reduce((count: number, row: any) => count + (Number(row?.meta?.changes) || 0), 0);
  if (accepted > 0) await env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(telemetryRouterId).run();
  return Response.json({ success: true, accepted, duplicate: accepted === 0 }, { headers });
}

export async function handleMikrotikAgentAccounting(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  console.warn("MikroTik PPPoE accounting request received", { method: request.method, hasJsonContentType: (request.headers.get("Content-Type") || "").toLowerCase().includes("application/json") });
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405, headers });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required." }, { status: 415, headers });
  }
  const identity = await authenticateMikrotikAgentRequest(request, env);
  if (!identity) {
    console.warn("MikroTik PPPoE accounting rejected", { stage: "authentication", status: 401 });
    return Response.json({ success: false, error: "Invalid or disabled router agent token." }, { status: 401, headers: routerAgentUnauthorizedHeaders });
  }
  let raw = "", body: any;
  try {
    raw = await request.text();
    if (raw.length > 8192) {
      console.warn("MikroTik PPPoE accounting rejected", { routerId: identity.routerId, stage: "body_size", status: 413, bytes: raw.length });
      return Response.json({ success: false, error: "Accounting batch exceeds 8 KiB." }, { status: 413, headers });
    }
    body = JSON.parse(raw);
  } catch (error) {
    console.warn("MikroTik PPPoE accounting rejected", { routerId: identity.routerId, stage: "json_parse", status: 400, message: error instanceof Error ? error.message : String(error) });
    return Response.json({ success: false, error: "Invalid accounting JSON." }, { status: 400, headers });
  }

  const eventId = String(body?.event_id || "").trim();
  const timestamp = String(body?.timestamp || "").trim();
  const timestampMs = Date.parse(timestamp);
  const complete = body?.snapshot_complete === true || body?.snapshot_complete === "true";
  const rawRecords = body?.records;
  // RouterOS versions can serialize an empty :toarray "" as a missing/empty
  // value or a one-item array containing an empty string. Treat those forms as
  // an empty complete snapshot only; never discard malformed non-empty batches.
  const emptyRouterArray = complete && (rawRecords == null || rawRecords === "" ||
    (Array.isArray(rawRecords) && rawRecords.length === 1 && rawRecords[0] === ""));
  const records = Array.isArray(rawRecords) ? (emptyRouterArray ? [] : rawRecords) : emptyRouterArray ? [] : null;
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(eventId) || !Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > 5 * 60 * 1000 || !records || records.length > 20 || (!records.length && !complete)) {
    const firstItem = Array.isArray(body) ? body[0] : null;
    const bodyArrayShape = Array.isArray(body) ? body.slice(0, 8).map((item: unknown) => ({
      type: Array.isArray(item) ? "array" : item === null ? "null" : typeof item,
      length: typeof item === "string" ? item.length : Array.isArray(item) ? item.length : null,
      booleanValue: typeof item === "boolean" ? item : null,
      objectKeys: item && typeof item === "object" && !Array.isArray(item) ? Object.keys(item).slice(0, 12) : [],
      firstNestedType: Array.isArray(item) && item.length ? Array.isArray(item[0]) ? "array" : item[0] === null ? "null" : typeof item[0] : null
    })) : [];
    console.warn("MikroTik PPPoE accounting rejected", { routerId: identity.routerId, stage: "payload_validation", status: 400, bodyBytes: raw.length, bodyType: Array.isArray(body) ? "array" : body === null ? "null" : typeof body, bodyLength: Array.isArray(body) ? body.length : null, bodyKeys: body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body).slice(0, 12) : [], bodyArrayShape, firstItemType: Array.isArray(body) ? Array.isArray(firstItem) ? "array" : firstItem === null ? "null" : typeof firstItem : null, firstItemKeys: firstItem && typeof firstItem === "object" && !Array.isArray(firstItem) ? Object.keys(firstItem).slice(0, 12) : [], eventIdLength: eventId.length, timestampValid: Number.isFinite(timestampMs), timestampSkewSeconds: Number.isFinite(timestampMs) ? Math.round(Math.abs(Date.now() - timestampMs) / 1000) : null, recordsType: Array.isArray(rawRecords) ? "array" : rawRecords === null ? "null" : typeof rawRecords, recordCount: records?.length ?? null, snapshotComplete: complete });
    return Response.json({ success: false, error: "Invalid accounting event, timestamp, or batch." }, { status: 400, headers });
  }

  const router = await env.DB.prepare(`SELECT r.id AS network_router_id,s.accounting_enabled,s.session_enabled,s.usage_enabled,
      s.sampling_interval_seconds
    FROM network_ingest_routers r JOIN btrc_accounting_router_settings s ON s.router_id=r.id
    WHERE r.mikrotik_router_id=? AND r.is_active=1 ORDER BY r.id`).bind(identity.routerId).all<any>();
  if (router.results?.length !== 1) {
    console.warn("MikroTik PPPoE accounting rejected", { routerId: identity.routerId, stage: "router_mapping", status: 409, mappingCount: router.results?.length ?? 0 });
    return Response.json({ success: false, error: "This PPPoE agent must map to exactly one active network telemetry router." }, { status: 409, headers });
  }
  const settings = router.results[0], networkRouterId = Number(settings.network_router_id);
  if (Number(settings.accounting_enabled) !== 1 || (Number(settings.session_enabled) !== 1 && Number(settings.usage_enabled) !== 1)) {
    console.warn("MikroTik PPPoE accounting rejected", { routerId: identity.routerId, networkRouterId, stage: "accounting_settings", status: 409, accountingEnabled: Number(settings.accounting_enabled), sessionEnabled: Number(settings.session_enabled), usageEnabled: Number(settings.usage_enabled) });
    return Response.json({ success: false, error: "PPPoE accounting is disabled for this router." }, { status: 409, headers });
  }

  const limit = await env.DB.prepare(`INSERT INTO network_accounting_ingest_rate_limits(router_id,window_started_at,request_count)
    VALUES(?,unixepoch(),1) ON CONFLICT(router_id) DO UPDATE SET
    request_count=CASE WHEN window_started_at<=unixepoch()-60 THEN 1 ELSE request_count+1 END,
    window_started_at=CASE WHEN window_started_at<=unixepoch()-60 THEN unixepoch() ELSE window_started_at END
    RETURNING request_count`).bind(networkRouterId).first<any>();
  if (Number(limit?.request_count || 0) > 1200) return Response.json({ success: false, error: "Accounting rate limit exceeded." }, { status: 429, headers: { ...headers, "Retry-After": "60" } });

  const normalized: any[] = [];
  const validated: any[] = [];
  let unmatchedCustomerCount = 0;
  for (const row of records) {
    const username = String(row?.pppoe_username || "").trim().slice(0, 128);
    const sessionId = String(row?.session_id || "").trim().slice(0, 128);
    // Missing RouterOS counters can serialize as null. Number(null), false and
    // an empty string all become zero; none is a measured zero-byte counter.
    const counterValue = (value: unknown) => typeof value === "number" ||
      (typeof value === "string" && /^\d+$/.test(value)) ? Number(value) : NaN;
    const upload = counterValue(row?.upload_bytes_total), download = counterValue(row?.download_bytes_total);
    const rawSessionUptimeSeconds = Number(row?.session_uptime_seconds);
    const sessionUptimeSeconds = parseRouterOsUptimeSeconds(row?.session_uptime) ??
      (Number.isSafeInteger(rawSessionUptimeSeconds) && rawSessionUptimeSeconds >= 0 && rawSessionUptimeSeconds <= 315576000
        ? rawSessionUptimeSeconds : null);
    const sessionStartedAt = sessionUptimeSeconds === null
      ? timestamp : new Date(timestampMs - sessionUptimeSeconds * 1000).toISOString();
    if (!username || !sessionId || !Number.isSafeInteger(upload) || upload < 0 || !Number.isSafeInteger(download) || download < 0) {
      console.warn("MikroTik PPPoE accounting rejected", { routerId: identity.routerId, networkRouterId, stage: "record_validation", status: 400, hasUsername: !!username, hasSessionId: !!sessionId, uploadValid: Number.isSafeInteger(upload) && upload >= 0, downloadValid: Number.isSafeInteger(download) && download >= 0 });
      return Response.json({ success: false, error: "Each record needs a PPPoE username, session ID, and non-negative byte counters." }, { status: 400, headers });
    }
    const remoteRaw = String(row?.remote_ip || "").trim();
    const remoteIp = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(remoteRaw) || /^[0-9a-f:]+$/i.test(remoteRaw) ? remoteRaw.slice(0, 45) : null;
    const ipv6PrefixRaw = String(row?.ipv6_prefix || "").trim();
    const ipv6PrefixBits = ipv6PrefixRaw.includes("/") ? Number(ipv6PrefixRaw.split("/")[1]) : 128;
    const ipv6Prefix = ipv6PrefixRaw.includes(":") && /^[0-9a-f:]+(?:\/(?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-8]))?$/i.test(ipv6PrefixRaw) && Number.isInteger(ipv6PrefixBits) && ipv6PrefixBits >= 0 && ipv6PrefixBits <= 128 ? ipv6PrefixRaw.slice(0, 64) : null;
    const ipv6AddressRaw = String(row?.ipv6_address || "").trim();
    const ipv6Address = isGlobalIpv6Address(ipv6AddressRaw) ? ipv6AddressRaw.toLowerCase() : null;
    const callerId = String(row?.caller_id || "").trim().slice(0, 64) || null;
    validated.push({ username, sessionId, upload, download, remoteIp, ipv6Prefix, ipv6Address, callerId, sessionUptimeSeconds, sessionStartedAt });
  }

  // One bounded lookup, preserving SQLite's case/trim semantics and exact
  // per-router eligibility. Deduplicate lookup keys, not incoming records.
  const customerBySlot = new Map<number, any>();
  if (validated.length) {
    const placeholders = validated.map((_, i) => "(" + i + ",?)").join(",");
    const matches = await env.DB.prepare(`WITH requested(slot,username) AS (VALUES ${placeholders}),
      requested_keys AS (SELECT DISTINCT lower(trim(username)) AS username FROM requested),
      eligible AS (SELECT lower(trim(c.username)) AS username,MIN(c.id) AS customer_id,COUNT(*) AS match_count
        FROM customers c LEFT JOIN packages p ON p.id=c.package_id
        WHERE lower(trim(c.username)) IN (SELECT username FROM requested_keys)
          AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=?
          AND lower(COALESCE(c.protocol_type,''))='pppoe' AND c.archived_at IS NULL
        GROUP BY lower(trim(c.username)))
      SELECT r.slot,c.id,c.client_code FROM requested r JOIN eligible e ON e.username=lower(trim(r.username)) AND e.match_count=1
        JOIN customers c ON c.id=e.customer_id ORDER BY r.slot`)
      .bind(...validated.map(row => row.username),identity.routerId).all<any>();
    if (!Array.isArray(matches.results) || (matches as {success?:boolean}).success === false) throw Error("Accounting customer lookup unavailable");
    for (const match of matches.results) customerBySlot.set(Number(match.slot), match);
  }
  const matched = validated.flatMap((row, i) => {
    const customer = customerBySlot.get(i);
    if (!customer) { unmatchedCustomerCount++; return []; }
    return [{...row, customer}];
  });

  // Preserve the indexed latest-sample lookup, router isolation and counter
  // ordering. One read per batch, without replay or alternate accounting.
  const previousBySession = new Map<string, any>();
  if (Number(settings.usage_enabled) === 1 && matched.length) {
    const sessionIds = [...new Set<string>(matched.map(row => row.sessionId))];
    const placeholders = sessionIds.map(() => "(?)").join(",");
    const previous = await env.DB.prepare(`WITH requested(session_id) AS (VALUES ${placeholders})
      SELECT r.session_id,s.upload_bytes_total,s.download_bytes_total,s.sampled_at
      FROM requested r JOIN network_pppoe_usage_samples s ON s.id=(
        SELECT p.id FROM network_pppoe_usage_samples p WHERE p.router_id=? AND p.session_id=r.session_id
        ORDER BY p.sampled_at DESC,p.id DESC LIMIT 1)`).bind(...sessionIds,networkRouterId).all<any>();
    if (!Array.isArray(previous.results) || (previous as {success?:boolean}).success === false) throw Error("Accounting previous counters unavailable");
    for (const row of previous.results) previousBySession.set(row.session_id,row);
  }
  for (const row of matched) {
    const previous = previousBySession.get(row.sessionId);
    if (previous && timestampMs <= Date.parse(String(previous.sampled_at))) {
      console.warn("MikroTik PPPoE accounting rejected", { routerId: identity.routerId, networkRouterId, stage: "out_of_order", status: 409 });
      return Response.json({ success: false, error: "Out-of-order PPPoE session counters were rejected." }, { status: 409, headers });
    }
    const upDelta = previous && row.upload >= Number(previous.upload_bytes_total) ? row.upload - Number(previous.upload_bytes_total) : row.upload;
    const downDelta = previous && row.download >= Number(previous.download_bytes_total) ? row.download - Number(previous.download_bytes_total) : row.download;
    normalized.push({...row,upDelta,downDelta});
  }

  const duplicate = await env.DB.prepare("SELECT 1 FROM network_accounting_events WHERE router_id=? AND event_id=?").bind(networkRouterId, eventId).first();
  if (duplicate) {
    console.warn("MikroTik PPPoE accounting duplicate", { routerId: networkRouterId, eventIdLength: eventId.length });
    return Response.json({ success: true, duplicate: true, accepted: 0 }, { headers });
  }
  // IPv6 metadata is optional on existing accounting installations. Discover
  // these two columns once, without changing schema or hiding real D1 errors.
  const sessionColumnNames = Number(settings.session_enabled) === 1 && normalized.length
    ? new Set((await env.DB.prepare("PRAGMA table_info(network_pppoe_sessions)").all<{ name: string }>()).results.map(column => column.name))
    : new Set<string>();
  const ipv6Columns = (["ipv6_prefix", "ipv6_address"] as const).filter(column => sessionColumnNames.has(column));
  const ipv6ColumnSql = ipv6Columns.map(column => "," + column).join("");
  const ipv6ValueSql = ipv6Columns.map(() => ",?").join("");
  const ipv6UpdateSql = ipv6Columns.map(column => column === "ipv6_prefix"
    ? "ipv6_prefix=COALESCE(excluded.ipv6_prefix,network_pppoe_sessions.ipv6_prefix),"
    : "ipv6_address=excluded.ipv6_address,").join("\n");
  const statements: any[] = [];
  for (const row of normalized) {
    if (Number(settings.session_enabled) === 1) statements.push(env.DB.prepare(`INSERT INTO network_pppoe_sessions(
      router_id,customer_id,pppoe_username,customer_code,session_id,caller_id,service_name,remote_ip${ipv6ColumnSql},started_at,last_seen_at,
      duration_seconds,upload_bytes,download_bytes,status,source_event_id,updated_at)
      VALUES(?,?,?,?,?,?,'pppoe',?${ipv6ValueSql},?,?,?,?,?,'active',?,datetime('now'))
      ON CONFLICT(router_id,session_id) DO UPDATE SET customer_id=COALESCE(excluded.customer_id,network_pppoe_sessions.customer_id),
      customer_code=COALESCE(excluded.customer_code,network_pppoe_sessions.customer_code),caller_id=COALESCE(excluded.caller_id,network_pppoe_sessions.caller_id),
      remote_ip=COALESCE(excluded.remote_ip,network_pppoe_sessions.remote_ip),
      ${ipv6UpdateSql}
      started_at=CASE WHEN excluded.duration_seconds>0 THEN excluded.started_at ELSE network_pppoe_sessions.started_at END,
      last_seen_at=excluded.last_seen_at,duration_seconds=MAX(network_pppoe_sessions.duration_seconds,excluded.duration_seconds),
      upload_bytes=MAX(network_pppoe_sessions.upload_bytes,excluded.upload_bytes),download_bytes=MAX(network_pppoe_sessions.download_bytes,excluded.download_bytes),
      ended_at=NULL,status='active',source_event_id=excluded.source_event_id,updated_at=datetime('now')`)
      .bind(networkRouterId,row.customer?.id??null,row.username,row.customer?.client_code??null,row.sessionId,row.callerId,row.remoteIp,
        ...ipv6Columns.map(column => column === "ipv6_prefix" ? row.ipv6Prefix : row.ipv6Address),
        row.sessionStartedAt,timestamp,row.sessionUptimeSeconds??0,row.upload,row.download,eventId));
    if (Number(settings.usage_enabled) === 1) statements.push(env.DB.prepare(`INSERT OR IGNORE INTO network_pppoe_usage_samples(
      router_id,customer_id,pppoe_username,customer_code,session_id,remote_ip,upload_bytes_total,download_bytes_total,
      upload_bytes_delta,download_bytes_delta,sampled_at,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(networkRouterId,row.customer?.id??null,row.username,row.customer?.client_code??null,row.sessionId,row.remoteIp,row.upload,row.download,row.upDelta,row.downDelta,timestamp,eventId));
  }
  if (complete && Number(settings.session_enabled) === 1) statements.push(env.DB.prepare(`UPDATE network_pppoe_sessions
    SET status='closed',ended_at=COALESCE(ended_at,?),updated_at=datetime('now')
    WHERE router_id=? AND status='active' AND julianday(last_seen_at)<julianday(?)`).bind(timestamp,networkRouterId,timestamp));
  statements.push(env.DB.prepare("INSERT OR IGNORE INTO network_accounting_events(router_id,event_id,event_type,source_timestamp,record_count) VALUES(?,?,'pppoe_usage_sample',?,?)")
    .bind(networkRouterId,eventId,timestamp,Math.max(1,normalized.length)));
  for (let i=0;i<statements.length;i+=100) await env.DB.batch(statements.slice(i,i+100));
  await env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(networkRouterId).run();
  console.warn("MikroTik PPPoE accounting accepted", { routerId: networkRouterId, receivedRecordCount: records.length, recordCount: normalized.length, unmatchedCustomerCount, snapshotComplete: complete, usageEnabled: Number(settings.usage_enabled) === 1, sessionEnabled: Number(settings.session_enabled) === 1 });
  return Response.json({ success: true, accepted: normalized.length, snapshot_complete: complete }, { headers });
}

export async function handleMikrotikAgentAck(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }): Promise<Response> {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required." }, { status: 415 });
  }
  const identity = await authenticateMikrotikAgentRequest(request, env);
  if (!identity) return Response.json({ success: false, error: "Invalid or disabled router agent token." }, { status: 401, headers: routerAgentUnauthorizedHeaders });
  let body: any;
  let rawBody = "";
  try { rawBody = await request.text(); body = JSON.parse(rawBody); }
  catch {
    const error = "Router agent acknowledgement was not valid JSON.";
    await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET last_error=? WHERE router_id=?").bind(error, identity.routerId).run();
    console.warn("MikroTik agent ack rejected: invalid JSON", { routerId: identity.routerId, bytes: rawBody.length });
    return Response.json({ success: false, error }, { status: 400 });
  }
  // Split roles use an explicit protocol envelope. This rejects accidental
  // monitor/IPAM acknowledgements; the shared legacy token is not a new
  // credential-level permission boundary. Role-less legacy ACKs stay valid.
  const ackRole = body?.agent_role;
  if (ackRole !== undefined && ackRole !== "pppoe" && ackRole !== "monitor")
    return Response.json({ success:false,error:"Invalid agent role" },{status:400});
  if (ackRole === "monitor" || (ackRole === "pppoe" && Object.prototype.hasOwnProperty.call(body,"ipam_binding")))
    return Response.json({ success:false,error:"This agent role cannot acknowledge that operation" },{status:403});
  const rawResults = Array.isArray(body) ? body : body?.results ?? body?.result ?? body?.command_results;
  if(body?.ipam_binding){
    const accepted=await acknowledgeAddressBinding(env.DB,identity.routerId,body.ipam_binding);
    return Response.json({success:accepted},{status:accepted?200:409,headers:{"Cache-Control":"no-store"}});
  }
  const results = Array.isArray(rawResults)
    ? rawResults
    : rawResults && typeof rawResults === "object"
      ? Object.values(rawResults)
      : body && typeof body === "object" && Number.isSafeInteger(Number(body.id))
        ? [body]
      : null;
  if (!results || results.length > 50) {
    const keys = body && typeof body === "object" ? Object.keys(body).slice(0, 8).join(",") : typeof body;
    const error = !results ? "Router agent acknowledgement has no result list (received: " + (keys || "empty") + ")." : "Send up to 50 command results.";
    await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET last_error=? WHERE router_id=?").bind(error, identity.routerId).run();
    console.warn("MikroTik agent ack rejected: result list invalid", { routerId: identity.routerId, keys, count: results?.length ?? null });
    return Response.json({ success: false, error }, { status: 400 });
  }
  const pollLatencyMs = routerOsDurationToMilliseconds(body?.poll_duration);
  if (pollLatencyMs !== null) {
    await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET last_latency_ms=?,last_latency_at=datetime('now') WHERE router_id=?")
      .bind(pollLatencyMs, identity.routerId).run();
  }
  const statements: any[] = [];
  const controlAcks: {customerId:number;version:number;observed:"on"|"off"}[] = [];
  const acknowledgedClients: {customerId:number;profile:string|null;username:string;claimedAt:string|null;profileSynced:boolean}[] = [];
  let accepted = 0, failed = 0;
  const legacyFence=await legacyQueueFence(env.DB);
  for (const result of results) {
    const id = Number(result?.id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const command = await env.DB.prepare("SELECT id,customer_id,claimed_at FROM mikrotik_agent_commands WHERE id=? AND router_id=? AND status='claimed'"+legacyFence)
      .bind(id, identity.routerId).first<any>();
    if (!command) continue;
    const resultSuccess = result?.success === true || String(result?.success).toLowerCase() === "true";
    const resultEnabled = typeof result?.enabled === "boolean" ? result.enabled : String(result?.enabled).toLowerCase() === "true" ? true : String(result?.enabled).toLowerCase() === "false" ? false : null;
    const resultOnline = typeof result?.online === "boolean" ? result.online : String(result?.online).toLowerCase() === "true" ? true : String(result?.online).toLowerCase() === "false" ? false : null;
    // An OFF acknowledgement is never successful while PPPoE is still active.
    if (resultSuccess && resultEnabled !== null && resultOnline !== null && (resultEnabled || !resultOnline)) {
      const enabled = resultEnabled ? 1 : 0, status = resultOnline ? "online" : "offline";
      const username = String(result.username || "").trim().slice(0, 128), profile = String(result.profile || "").trim().slice(0, 128) || null;
      const profileSynced = result?.profile_synced === false || String(result?.profile_synced).toLowerCase() === "false" ? 0 : 1;
      acknowledgedClients.push({customerId:Number(command.customer_id),profile,username,claimedAt:command.claimed_at || null,profileSynced:profileSynced === 1});
      const profileWarning = String(result?.profile_warning || "").trim().slice(0, 240) || null;
      statements.push(env.DB.prepare("UPDATE mikrotik_agent_commands SET status='completed',completed_at=datetime('now'),last_error=? WHERE id=? AND status='claimed'").bind(profileWarning, id));
      statements.push(env.DB.prepare(`INSERT INTO customer_mikrotik_service_state(customer_id,router_id,pppoe_username,service_enabled,updated_by_staff_id,updated_at)
        VALUES(?,?,?,?,NULL,datetime('now')) ON CONFLICT(customer_id) DO UPDATE SET router_id=excluded.router_id,
        pppoe_username=excluded.pppoe_username,service_enabled=excluded.service_enabled,updated_at=datetime('now')`)
        .bind(command.customer_id, identity.routerId, username, enabled));
      statements.push(env.DB.prepare(`INSERT INTO customer_connection_state(customer_id,connection_status,status_source,offline_since,last_online_at,last_checked_at,last_session_id,updated_at)
        VALUES(?,?,'mikrotik',CASE WHEN ?='offline' THEN datetime('now') ELSE NULL END,
        CASE WHEN ?='online' THEN datetime('now') ELSE NULL END,datetime('now'),NULL,datetime('now'))
        ON CONFLICT(customer_id) DO UPDATE SET connection_status=excluded.connection_status,status_source='mikrotik',
        offline_since=CASE WHEN excluded.connection_status='online' THEN NULL WHEN customer_connection_state.connection_status='offline' AND customer_connection_state.offline_since IS NOT NULL THEN customer_connection_state.offline_since ELSE datetime('now') END,
        last_online_at=CASE WHEN excluded.connection_status='online' THEN datetime('now') ELSE customer_connection_state.last_online_at END,
        last_checked_at=datetime('now'),last_session_id=NULL,updated_at=datetime('now')`)
        .bind(command.customer_id, status, status, status));
      statements.push(env.DB.prepare(`INSERT INTO customer_mikrotik_agent_state(customer_id,router_id,profile_name,service_enabled,connection_status,last_checked_at,last_command_id)
        VALUES(?,?,?,?,?,datetime('now'),?) ON CONFLICT(customer_id) DO UPDATE SET router_id=excluded.router_id,
        profile_name=excluded.profile_name,service_enabled=excluded.service_enabled,connection_status=excluded.connection_status,
        last_checked_at=datetime('now'),last_command_id=excluded.last_command_id`)
        .bind(command.customer_id, identity.routerId, profile, enabled, status, id));
      statements.push(env.DB.prepare(`UPDATE customer_mikrotik_service_desired SET sync_status='synced',last_attempt_at=datetime('now'),
        last_synced_at=datetime('now'),last_router_reachable=1,last_error=? WHERE customer_id=? AND desired_enabled=?`)
        .bind(profileWarning, command.customer_id, enabled));
      statements.push(env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(?,'mikrotik-agent-sync',?)")
        .bind(command.customer_id, JSON.stringify({ router_id: identity.routerId, service_enabled: resultEnabled, profile_name: profile, profile_synced: Boolean(profileSynced), profile_warning: profileWarning, online: resultOnline, source: "router-agent", billing_changed: false })));
      // ACK only the exact switch version and PPPoE username originally sent.
      // Newer ON/OFF requests remain Pending, never falsely marked Synced.
      // RouterOS Agent 1.18 (already running on JOS-R5) does not echo a
      // control_version. Compatibility ACK is safe ONLY if the request clearly
      // predates the command's DB claim, the username and observed state match,
      // and the agent returned verified success. Same-second requests stay
      // pending instead of risking a stale ON/OFF acknowledgement.
      const observed = resultEnabled ? "on" : "off";
      let controlVersion = Number(result?.control_version);
      const versionlessAck = result && typeof result === "object" &&
        !Object.prototype.hasOwnProperty.call(result, "control_version");
      if ((!Number.isSafeInteger(controlVersion) || controlVersion <= 0) &&
          versionlessAck && command.claimed_at && username) {
        const compatible = await env.DB.prepare(`SELECT version FROM customer_connection_control
          WHERE customer_id=? AND requested_pppoe_username=? AND desired_state=?
            AND datetime(requested_at)<datetime(?)
            AND sync_state IN ('pending','failed')`)
          .bind(command.customer_id, username, observed, command.claimed_at)
          .first<{version:number}>();
        if (compatible) controlVersion = Number(compatible.version);
      }
      if (Number.isSafeInteger(controlVersion) && controlVersion > 0 && username) {
        statements.push(env.DB.prepare(`UPDATE customer_connection_control SET sync_state='synced',
          last_attempt_at=datetime('now'),last_attempt_router_id=(
            SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1 ORDER BY id LIMIT 1),
          last_error=NULL,last_synced_at=datetime('now'),last_synced_state=desired_state,retry_count=0,next_retry_at=NULL
          WHERE customer_id=? AND version=? AND requested_pppoe_username=? AND desired_state=?
            AND sync_state IN ('pending','failed')
            AND EXISTS (SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
                        WHERE c.id=? AND c.archived_at IS NULL
                        AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=?)`)
          .bind(identity.routerId, command.customer_id, controlVersion, username, observed,
                command.customer_id, identity.routerId));
        controlAcks.push({customerId:Number(command.customer_id),version:controlVersion,observed});
      }
      accepted++;
    } else {
      const error = String(result?.error || "RouterOS agent could not apply the requested PPPoE state.").slice(0, 240);
      statements.push(env.DB.prepare("UPDATE mikrotik_agent_commands SET status='failed',completed_at=datetime('now'),last_error=? WHERE id=? AND status='claimed'").bind(error, id));
      statements.push(env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET last_error=? WHERE router_id=?").bind(error, identity.routerId));
      // Keep the customer switch honest when RouterOS explicitly rejects a
      // command. A negative ACK must not leave the desired state Pending forever.
      const controlVersion = Number(result?.control_version);
      const controlUsername = String(result?.username || "").trim().slice(0, 128);
      if (Number.isSafeInteger(controlVersion) && controlVersion > 0 && controlUsername) {
        statements.push(env.DB.prepare(`UPDATE customer_connection_control SET sync_state='failed',
          last_attempt_at=datetime('now'),last_attempt_router_id=(
            SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1 ORDER BY id LIMIT 1),
          last_error=?,retry_count=retry_count+1,next_retry_at=datetime('now','+60 seconds')
          WHERE customer_id=? AND version=? AND requested_pppoe_username=?
            AND sync_state IN ('pending','failed')`)
          .bind(identity.routerId,error,command.customer_id,controlVersion,controlUsername));
      }
      failed++;
    }
  }
  for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));
  // A newer switch, profile, password or PPPoE login edit may land while
  // RouterOS applies the old command. Requeue after the old ACK is recorded.
  // Reconciliation is idempotent and the helper deduplicates pending commands.
  for (const applied of acknowledgedClients) {
    const current = await env.DB.prepare(`SELECT c.username,c.updated_at,
      COALESCE(NULLIF(trim(c.mikrotik_profile),''),p.mikrotik_profile_name) AS intended_profile
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL`)
      .bind(applied.customerId).first<{username:string;updated_at:string|null;intended_profile:string|null}>();
    const control = controlAcks.find(item=>item.customerId===applied.customerId);
    const controlState = control
      ? await env.DB.prepare("SELECT version,desired_state FROM customer_connection_control WHERE customer_id=?")
          .bind(control.customerId).first<{version:number;desired_state:string}>()
      : null;
    const newerControl = Boolean(control && controlState &&
      (Number(controlState.version)!==control.version || controlState.desired_state!==control.observed));
    // A router can explicitly report "profile not synced" if the selected
    // profile is absent. Do not endlessly requeue the same impossible change:
    // retain the warning and retry only after a newer staff edit / agent event.
    const profileChanged = Boolean(applied.profileSynced && current &&
      String(current.intended_profile || "").trim() &&
      String(current.intended_profile).trim() !== String(applied.profile || "").trim());
    const loginChanged = Boolean(current && String(current.username || "").trim() !== applied.username);
    const editAfterClaim = Boolean(current?.updated_at && applied.claimedAt &&
      Date.parse(String(current.updated_at).replace(" ","T")+"Z") > Date.parse(String(applied.claimedAt).replace(" ","T")+"Z"));
    if(newerControl || (current && (profileChanged || loginChanged || editAfterClaim))) {
      await enqueueMikrotikAgentCommand(env.DB, identity.routerId, applied.customerId);
    }
  }
  if(acknowledgedClients.length && await outboundEnabled(env.DB,identity.routerId)){
    await env.DB.prepare("UPDATE mikrotik_router_connection_modes SET is_active_route=CASE WHEN mode_key='outbound_agent' AND enabled=1 THEN 1 ELSE 0 END WHERE router_id=?").bind(identity.routerId).run();
  }
  if (accepted && !failed) await env.DB.prepare("UPDATE mikrotik_router_agent_tokens SET last_error=NULL WHERE router_id=?").bind(identity.routerId).run();
  return Response.json({ success: true, accepted, failed }, { headers: { "Cache-Control": "no-store" } });
}

export async function issueMikrotikAgentToken(db: D1Database, routerId: number): Promise<string> {
  const token = createMikrotikAgentToken();
  const hash = await hashMikrotikToken(token);
  await db.prepare(`INSERT INTO mikrotik_router_agent_tokens(router_id,token_hash,pending_token_hash,is_active,created_at,last_seen_at,online_since_at,last_latency_ms,last_latency_at,profiles_synced_at,agent_version,last_error)
    VALUES(?,?,NULL,1,datetime('now'),NULL,NULL,NULL,NULL,NULL,NULL,NULL)
    ON CONFLICT(router_id) DO UPDATE SET pending_token_hash=excluded.token_hash,is_active=1,last_error=NULL`).bind(routerId, hash).run();
  return token;
}

async function scopeAllowed(db: D1Database, session: any, branchId: number | null, popId: number | null): Promise<boolean> {
  if (session.role === "admin" || session.role === "super_admin") return true;
  if (!branchId) return false;
  return Boolean(await db.prepare("SELECT 1 AS ok FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1")
    .bind(session.staffId, branchId, popId).first());
}

export async function handleMikrotikAgentAdmin(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }, session: any): Promise<Response> {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405 });
  const form = await request.formData(), routerId = Number(form.get("router_id") || 0), action = String(form.get("action") || "");
  if (!Number.isSafeInteger(routerId) || routerId < 1 || action !== "rotate") return Response.json({ success: false, error: "Only staged Router Agent token rotation is supported here." }, { status: 400 });
  const router = await env.DB.prepare("SELECT id,connection_mode,branch_id,pop_id,is_active FROM erp_mikrotik_routers WHERE id=?").bind(routerId).first<any>();
  if (!router || Number(router.is_active) !== 1 || (router.connection_mode !== "router_agent" && !await outboundEnabled(env.DB,routerId))) return Response.json({ success: false, error: "Active Router Agent not found." }, { status: 404 });
  if (!await scopeAllowed(env.DB, session, router.branch_id == null ? null : Number(router.branch_id), router.pop_id == null ? null : Number(router.pop_id))) return Response.json({ success: false, error: "Router is outside your assigned Branch/POP scope." }, { status: 403 });
  const token = await issueMikrotikAgentToken(env.DB, routerId);
  return Response.json({ success: true, router_id: routerId, token, message: "New RouterOS agent token created. Copy it now; it will not be shown again." }, { headers: { "Cache-Control": "no-store" } });
}

export async function handleMikrotikWebhookKeyAdmin(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }, session: any): Promise<Response> {
  if (!(session.role === "admin" || session.role === "super_admin")) return Response.json({ success: false, error: "Administrator permission required." }, { status: 403 });
  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT id,name,is_active,created_at,last_used_at FROM mikrotik_webhook_api_keys ORDER BY id DESC").all<any>();
    return Response.json({ success: true, keys: rows.results || [] }, { headers: { "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405 });
  const form = await request.formData(), action = String(form.get("action") || ""), id = Number(form.get("id") || 0);
  if (action === "revoke") {
    if (!Number.isSafeInteger(id) || id < 1) return Response.json({ success: false, error: "Select a webhook key." }, { status: 400 });
    await env.DB.prepare("UPDATE mikrotik_webhook_api_keys SET is_active=0 WHERE id=?").bind(id).run();
    return Response.json({ success: true, message: "Webhook key revoked." });
  }
  if (action !== "create") return Response.json({ success: false, error: "Unsupported webhook key action." }, { status: 400 });
  const name = String(form.get("name") || "ERP webhook").trim().slice(0, 80) || "ERP webhook";
  const token = "joshook_" + toHex(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await hashMikrotikToken(token);
  await env.DB.prepare("INSERT INTO mikrotik_webhook_api_keys(name,key_hash,created_by_staff_id) VALUES(?,?,?)").bind(name, hash, session.staffId).run();
  return Response.json({ success: true, token, endpoint: "/api/integrations/mikrotik/webhook", message: "Copy this API key now; it will not be shown again." }, { headers: { "Cache-Control": "no-store" } });
}

export async function handleMikrotikWebhook(request: Request, env: { DB:D1Database; PPPOE_ENCRYPTION_KEY?:string }): Promise<Response> {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return Response.json({ success: false, error: "JSON request body required." }, { status: 415 });
  const match = (request.headers.get("Authorization") || "").match(/^Bearer\s+(joshook_[0-9a-f]{64})$/i);
  if (!match) return Response.json({ success: false, error: "Webhook API key required." }, { status: 401 });
  const keyHash = await hashMikrotikToken(match[1]);
  const key = await env.DB.prepare("SELECT id FROM mikrotik_webhook_api_keys WHERE key_hash=? AND is_active=1").bind(keyHash).first<any>();
  if (!key) return Response.json({ success: false, error: "Webhook API key is invalid or revoked." }, { status: 401 });
  let body: any;
  try { body = await request.json(); } catch { return Response.json({ success: false, error: "Invalid JSON." }, { status: 400 }); }
  const eventId = String(body?.event_id || "").trim().slice(0, 120), action = String(body?.action || "");
  const customerId = Number(body?.customer_id || 0);
  if (!eventId || !Number.isSafeInteger(customerId) || customerId < 1 || !["sync_customer", "set_service", "set_profile"].includes(action)) {
    return Response.json({ success: false, error: "event_id, customer_id and a supported action are required." }, { status: 400 });
  }
  const previous = await env.DB.prepare("SELECT result FROM mikrotik_webhook_events WHERE event_id=?").bind(eventId).first<any>();
  if (previous && previous.result !== "failed") return Response.json({ success: true, duplicate: true, result: previous.result }, { headers: { "Cache-Control": "no-store" } });
  const customer = await env.DB.prepare(`SELECT c.id,c.username,c.status,c.expire_date,${customerGraceSql} AS grace_until,c.package_id,COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS mikrotik_router_id,p.mikrotik_profile_name,r.connection_mode,r.is_active
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
    WHERE c.id=? AND c.archived_at IS NULL`).bind(customerId).first<any>();
  const routerId = Number(customer?.mikrotik_router_id || 0);
  if (!customer || !Number.isSafeInteger(routerId) || routerId < 1 || Number(customer.is_active) !== 1) return Response.json({ success: false, error: "Customer has no active MikroTik router mapping." }, { status: 409 });
  if (customer.connection_mode !== "router_agent") return Response.json({ success: false, error: "This webhook endpoint currently queues changes for RouterOS outbound-agent routers. Register this router in agent mode first." }, { status: 409 });
  if (action === "set_service" && typeof body.enabled !== "boolean") return Response.json({ success: false, error: "set_service requires enabled=true or false." }, { status: 400 });
  if (action === "set_service" && body.enabled === true && isExpired(customer.expire_date) && String(customer.grace_until||"")<dhakaDateString()) return Response.json({ success: false, error: "Expired customers cannot be turned ON until their expiry date is updated." }, { status: 409 });
  if (action === "set_profile") {
    const profile = String(body.profile_name || "").trim();
    if (!profile || profile.length > 128) return Response.json({ success: false, error: "profile_name is required." }, { status: 400 });
    const valid = await env.DB.prepare("SELECT 1 AS ok FROM mikrotik_ppp_profiles WHERE router_id=? AND profile_name=?").bind(routerId, profile).first();
    if (!valid) return Response.json({ success: false, error: "Profile is not present in the selected router's synced profile list." }, { status: 409 });
    await env.DB.prepare("UPDATE customers SET mikrotik_profile=?,updated_at=datetime('now') WHERE id=?").bind(profile, customerId).run();
    await env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(?,'mikrotik-webhook-profile',?)")
      .bind(customerId, JSON.stringify({ profile_name: { old_value: customer.mikrotik_profile || customer.mikrotik_profile_name || null, new_value: profile }, source: "webhook", billing_changed: false })).run();
  }
  if (action === "set_service") {
    await env.DB.prepare(`INSERT INTO customer_mikrotik_service_desired(customer_id,desired_enabled,target_router_id,requested_by_staff_id,requested_at,sync_status,manual_override)
      VALUES(?,?,?,NULL,datetime('now'),'pending',0) ON CONFLICT(customer_id) DO UPDATE SET desired_enabled=excluded.desired_enabled,
      target_router_id=excluded.target_router_id,requested_by_staff_id=NULL,requested_at=datetime('now'),sync_status='pending',
      last_attempt_at=NULL,last_synced_at=NULL,last_router_reachable=NULL,last_error=NULL,manual_override=0`)
      .bind(customerId, body.enabled ? 1 : 0, routerId).run();
    await env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(?,'mikrotik-webhook-service',?)")
      .bind(customerId, JSON.stringify({ desired_enabled: body.enabled, source: "webhook", billing_changed: false })).run();
  }
  const pending = await env.DB.prepare("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(?,?,'sync','pending')")
    .bind(routerId, customerId).run();
  await env.DB.prepare(`INSERT INTO mikrotik_webhook_events(event_id,action,customer_id,result) VALUES(?,?,?,'queued')
    ON CONFLICT(event_id) DO UPDATE SET action=excluded.action,customer_id=excluded.customer_id,received_at=datetime('now'),result='queued'`)
    .bind(eventId, action, customerId).run();
  await env.DB.prepare("UPDATE mikrotik_webhook_api_keys SET last_used_at=datetime('now') WHERE id=?").bind(key.id).run();
  return Response.json({ success: true, queued: true, duplicate: Number(pending.meta?.changes || 0) === 0, billing_changed: false, message: "MikroTik request queued. The router applies it on its next secure poll." }, { headers: { "Cache-Control": "no-store" } });
}
