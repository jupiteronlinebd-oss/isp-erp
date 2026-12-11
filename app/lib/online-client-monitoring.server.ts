import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import type { CollectorTelemetryEnv } from "./collector-telemetry.server";
import { connectionTimestamp, type ConnectionHistory } from "./connection-duration";

/** Read historical connection evidence for an already authorized page. This
 * does not authorize liveness, commands or retention and never uses a router's
 * default logout timestamp. Empty history is different from unavailable data. */
export async function loadClientConnectionHistory(
  db: D1Database, customerIds: number[], actor: { staffId: number; allBranches: boolean }, now = Date.now(), receiver?:CollectorTelemetryEnv,
) {
  const ids = [...new Set(customerIds)].filter(id => Number.isSafeInteger(id) && id > 0);
  const unknown = (): ConnectionHistory => ({state:"unknown",lastConnectedAt:null,lastDisconnectedAt:null});
  const result = new Map<number, ConnectionHistory & {currentSessionStartedAt?: string|null}>(ids.map(id => [id, unknown()]));
  const scope = actor.allBranches ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = actor.allBranches ? [] : [actor.staffId];
  if(receiver?.COLLECTOR_SESSION_PAGE_STORAGE==="receiver"){
    const {collectorSessionGeneration,readCollectorCustomerSessions}=await import("./collector-telemetry.server");
    type Member={id:number;username:string;router_id:number;tenant_id:string};
    const grouped=new Map<number,Member[]>();
    for(let offset=0;offset<ids.length;offset+=90){
      const batch=ids.slice(offset,offset+90);
      try{
        const {results}=await db.prepare(`SELECT c.id,lower(trim(c.username)) username,er.id router_id,i.tenant_id
          FROM customers c LEFT JOIN packages p ON p.id=c.package_id
          JOIN erp_mikrotik_routers er ON er.id=COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id) AND er.is_active=1
          JOIN reseller_wallet_installation i ON i.singleton=1
          WHERE c.id IN (${batch.map(()=>"?").join(",")}) AND c.archived_at IS NULL
            AND lower(trim(c.protocol_type))='pppoe'
            AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers mr WHERE mr.router_id=er.id AND mr.tenant_id<>i.tenant_id)
            AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired'
              AND d.router_id IS NOT NULL AND d.router_id<>er.id)
            ${scope}`).bind(...batch,...scopeArgs).all<Member>();
        for(const row of results){
          const group=grouped.get(row.router_id)??[];
          group.push(row);grouped.set(row.router_id,group);
        }
      }catch{/* Missing scope or router evidence leaves these customers unknown. */}
    }
    const groups=[...grouped.entries()];
    for(let offset=0;offset<groups.length;offset+=8){
      await Promise.all(groups.slice(offset,offset+8).map(async ([router,rows])=>{
        try{
          const generation=await collectorSessionGeneration(receiver,rows[0].tenant_id,router);
          if(!generation?.published_generation)return;
          const byId=new Map(rows.map(row=>[row.id,row]));
          for(let start=0;start<rows.length;start+=251){
            const selected=rows.slice(start,start+251).map(row=>row.id);
            const sessions=await readCollectorCustomerSessions(receiver,router,generation.published_generation,selected);
            for(const session of sessions){
              if(!selected.includes(session.customer)||session.username!==byId.get(session.customer)?.username||
                session.observed_at_ms!==generation.published_at_ms||session.observed_at_ms>now||
                !Number.isSafeInteger(session.uptime_seconds)||session.uptime_seconds<3)continue;
              const started=session.observed_at_ms-session.uptime_seconds*1000;
              if(started<=0)continue;
              result.set(session.customer,{state:"connected",lastConnectedAt:new Date(session.observed_at_ms).toISOString(),
                lastDisconnectedAt:null,currentSessionStartedAt:new Date(started).toISOString()});
            }
          }
        }catch{/* Receiver failure does not invent a disconnected or never-connected state. */}
      }));
    }
    return result;
  }
  const nowText = new Date(now).toISOString();
  type EvidenceRow = { id:number;last_online_at:string|null;eligible:number;connection_status:string|null };
  type SessionHistoryRow = { customer_id:number;records:number;last_connected_at:string|null;last_disconnected_at:string|null };
  for (let offset = 0; offset < ids.length; offset += 90) {
    const batch = ids.slice(offset, offset + 90), marks = batch.map(() => "?").join(",");
    let rows: EvidenceRow[];
    try {
      const found: {success?: boolean; results?: EvidenceRow[]} = await db.prepare(`SELECT c.id,ccs.last_online_at,ccs.connection_status,
        CASE WHEN lower(COALESCE(c.protocol_type,''))='pppoe' AND trim(COALESCE(c.username,''))<>''
          AND er.is_active=1
          AND (SELECT COUNT(*) FROM network_ingest_routers ir WHERE ir.mikrotik_router_id=er.id AND ir.is_active=1)=1
          AND NOT EXISTS(SELECT 1 FROM customers other LEFT JOIN packages op ON op.id=other.package_id
            WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(COALESCE(other.protocol_type,''))='pppoe'
              AND lower(trim(other.username))=lower(trim(c.username))
              AND COALESCE(other.mikrotik_router_id,op.mikrotik_router_id)=er.id)
          AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired'
            AND d.router_id IS NOT NULL AND d.router_id<>er.id)
        THEN 1 ELSE 0 END AS eligible
        FROM customers c LEFT JOIN packages p ON p.id=c.package_id
        LEFT JOIN erp_mikrotik_routers er ON er.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
        LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id
        WHERE c.id IN (${marks}) AND c.archived_at IS NULL${scope}`).bind(...batch,...scopeArgs).all<EvidenceRow>();
      if (found.success === false || !Array.isArray(found.results)) continue;
      rows = found.results;
    } catch { continue; }
    const pending: EvidenceRow[] = [];
    for (const row of rows) {
      const observed = connectionTimestamp(row.last_online_at);
      if (Number.isFinite(observed) && observed <= now) {
        result.set(Number(row.id),{state:"connected",lastConnectedAt:row.last_online_at,lastDisconnectedAt:null});
      }
      // Keep durable positive evidence if accounting is unavailable, but still
      // read an actual session end instead of timing from a later ERP poll.
      pending.push(row);
    }
    if (!pending.length) continue;
    const pendingIds = pending.map(row => Number(row.id)), pendingMarks = pendingIds.map(() => "?").join(",");
    const evidence = new Map(pendingIds.map(id => [id,{available:true,records:0,connected:null as string|null,disconnected:null as string|null}]));
    // These are fixed schema identifiers, never input or production endpoints.
    // Count mismatched/invalid history too: it cannot be mistaken for an empty
    // history. Only canonical records matching the current router and username
    // can contribute timestamps. Legacy rows have no router/subscriber identity;
    // their presence prevents a false "never" but cannot prove a connection.
    for (const [table,start,end] of [["network_pppoe_sessions","started_at","ended_at"],["bandwidth_sessions","session_start","session_end"]] as const) {
      try {
        const canonical = table === "network_pppoe_sessions";
        const subscriberIdentity = `lower(trim(s.pppoe_username))=lower(trim(c.username))`;
        const identity = `${subscriberIdentity}
          AND EXISTS(SELECT 1 FROM network_ingest_routers ir WHERE ir.id=s.router_id
            AND ir.is_active=1 AND ir.mikrotik_router_id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id))`;
        const unassignedIdentity = `${subscriberIdentity}
          AND EXISTS(SELECT 1 FROM network_ingest_routers ir WHERE ir.id=s.router_id
            AND ir.mikrotik_router_id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id))`;
        const validStart = `s.customer_id=c.id AND trim(COALESCE(s.session_id,''))<>'' AND s.status IN ('active','closed')
          AND julianday(s.${start})>julianday('1970-01-01') AND julianday(s.${start})<=julianday(?) AND ${identity}`;
        // A matching unassigned session blocks a negative history claim, but is
        // never attributed to this customer as positive evidence. For overlapping
        // sessions, only fully closed history can establish the last disconnect.
        const query = canonical ? `WITH history AS (
          SELECT c.id AS customer_id,
            CASE WHEN ${validStart} THEN datetime(s.${start}) END AS connected_at,
            CASE WHEN ${validStart} AND s.status='closed' AND julianday(s.${end})>=julianday(s.${start})
              AND julianday(s.${end})<=julianday(?) THEN datetime(s.${end}) END AS disconnected_at
          FROM customers c LEFT JOIN packages p ON p.id=c.package_id
          JOIN ${table} s ON s.customer_id=c.id OR (s.customer_id IS NULL AND ${unassignedIdentity})
          WHERE c.id IN (${pendingMarks}) AND c.archived_at IS NULL${scope}
        ) SELECT customer_id,COUNT(*) AS records,MAX(connected_at) AS last_connected_at,
          CASE WHEN SUM(CASE WHEN connected_at IS NOT NULL AND disconnected_at IS NULL THEN 1 ELSE 0 END)=0
            THEN MAX(disconnected_at) END AS last_disconnected_at
          FROM history GROUP BY customer_id` : `SELECT s.customer_id,COUNT(*) AS records,
            NULL AS last_connected_at,NULL AS last_disconnected_at
          FROM ${table} s JOIN customers c ON c.id=s.customer_id
          WHERE c.id IN (${pendingMarks}) AND c.archived_at IS NULL${scope} GROUP BY s.customer_id`;
        const found: {success?: boolean; results?: SessionHistoryRow[]} = await db.prepare(query)
          .bind(...(canonical ? [nowText,nowText,nowText] : []),...pendingIds,...scopeArgs).all<SessionHistoryRow>();
        if (found.success === false || !Array.isArray(found.results)) throw new Error("Connection history unavailable");
        for (const row of found.results) {
          const item=evidence.get(Number(row.customer_id));if(!item)continue;
          item.records+=Number(row.records);
          for (const [field,value] of [["connected",row.last_connected_at],["disconnected",row.last_disconnected_at]] as const) {
            if (Number.isFinite(connectionTimestamp(value)) && (!item[field] || connectionTimestamp(value)>connectionTimestamp(item[field]))) item[field]=value;
          }
        }
      } catch { for (const item of evidence.values()) item.available=false; }
    }
    for (const row of pending) {
      const item=evidence.get(Number(row.id))!;
      if (item.connected && Number(row.eligible)===1) {
        const durable=result.get(Number(row.id))!.lastConnectedAt;
        const connected=durable && connectionTimestamp(durable)>connectionTimestamp(item.connected)?durable:item.connected;
        const disconnected=item.disconnected && connectionTimestamp(item.disconnected)>=connectionTimestamp(connected)?item.disconnected:null;
        result.set(Number(row.id),{state:"connected",lastConnectedAt:connected,lastDisconnectedAt:disconnected});
      }
      else if (item.available && item.records===0 && row.last_online_at===null && Number(row.eligible)===1)
        result.set(Number(row.id),{state:"never",lastConnectedAt:null,lastDisconnectedAt:null});
    }
    // online_since is only the first ERP observation, not the PPPoE start.
    // Read measured uptime independently of optional traffic/history retention.
    // Every source rechecks the current subscriber, router, staff and session.
    const onlineIds = pending.filter(row => Number(row.eligible)===1 && row.connection_status==="online").map(row => Number(row.id));
    if (!onlineIds.length) continue;
    const current = `WITH clock AS (SELECT ? AS now_ms), current_customers AS (
      SELECT c.id,lower(trim(c.username)) AS username,er.id AS router_id,ir.id AS ingest_router_id,ccs.last_session_id,
        installation.tenant_id,(julianday(ccs.online_since)-2440587.5)*86400000 AS transition_at_ms
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      JOIN erp_mikrotik_routers er ON er.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND er.is_active=1
      JOIN network_ingest_routers ir ON ir.mikrotik_router_id=er.id AND ir.is_active=1
      JOIN customer_connection_state ccs ON ccs.customer_id=c.id
      JOIN reseller_wallet_installation installation ON installation.singleton=1 CROSS JOIN clock
      WHERE c.id IN (${onlineIds.map(()=>"?").join(",")}) AND c.archived_at IS NULL
        AND lower(COALESCE(c.protocol_type,''))='pppoe' AND trim(COALESCE(c.username,''))<>''
        AND ccs.connection_status='online' AND trim(COALESCE(ccs.last_session_id,''))<>''
        AND julianday(ccs.last_checked_at) BETWEEN julianday((clock.now_ms-300000)/1000.0,'unixepoch') AND julianday(clock.now_ms/1000.0,'unixepoch')
        AND (ccs.online_since IS NULL OR julianday(ccs.online_since) BETWEEN julianday('1970-01-02') AND julianday(clock.now_ms/1000.0,'unixepoch'))
        AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers managed WHERE managed.router_id=er.id AND managed.tenant_id<>installation.tenant_id)
        AND (SELECT COUNT(*) FROM network_ingest_routers other_ir WHERE other_ir.mikrotik_router_id=er.id AND other_ir.is_active=1)=1
        AND NOT EXISTS(SELECT 1 FROM customers other LEFT JOIN packages op ON op.id=other.package_id
          WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(COALESCE(other.protocol_type,''))='pppoe'
            AND lower(trim(other.username))=lower(trim(c.username)) AND COALESCE(other.mikrotik_router_id,op.mikrotik_router_id)=er.id)
        AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired'
          AND d.router_id IS NOT NULL AND d.router_id<>er.id)${scope}
    )`;
    type UptimeRow = {customer_id:number;started_at_ms:number;observed_at_ms:number};
    const starts = new Map<number,UptimeRow>();
    const queries = [
      // Accounting persists started_at from measured session_uptime. A zero
      // default duration alone is not proof; consistency excludes old/reused IDs.
      `${current} SELECT c.id AS customer_id,(julianday(s.started_at)-2440587.5)*86400000 AS started_at_ms,
        (julianday(s.last_seen_at)-2440587.5)*86400000 AS observed_at_ms
        FROM current_customers c JOIN network_pppoe_sessions s ON s.router_id=c.ingest_router_id AND s.customer_id=c.id
          AND lower(trim(s.pppoe_username))=c.username AND s.session_id=c.last_session_id CROSS JOIN clock
        WHERE s.status='active' AND s.ended_at IS NULL AND s.duration_seconds BETWEEN 1 AND 315576000
          AND julianday(s.started_at)>julianday('1970-01-01') AND julianday(s.started_at)<=julianday(s.last_seen_at)
          AND ABS((julianday(s.last_seen_at)-julianday(s.started_at))*86400-s.duration_seconds)<=2
          AND (c.transition_at_ms IS NULL OR (julianday(s.last_seen_at)-2440587.5)*86400000+1>=c.transition_at_ms)
          AND julianday(s.last_seen_at) BETWEEN julianday((clock.now_ms-300000)/1000.0,'unixepoch') AND julianday(clock.now_ms/1000.0,'unixepoch')
          AND NOT EXISTS(SELECT 1 FROM network_pppoe_sessions other WHERE other.router_id=s.router_id AND other.id<>s.id
            AND other.customer_id=c.id AND lower(trim(other.pppoe_username))=c.username AND other.status='active' AND other.ended_at IS NULL
            AND julianday(other.last_seen_at) BETWEEN julianday((clock.now_ms-300000)/1000.0,'unixepoch') AND julianday(clock.now_ms/1000.0,'unixepoch'))`,
      // The authenticated Agent active list records RouterOS uptime directly,
      // including a measured zero at session start. Tenant and incarnation matter.
      `${current} SELECT c.id AS customer_id,s.observed_at_ms-s.uptime_seconds*1000 AS started_at_ms,s.observed_at_ms
        FROM current_customers c JOIN mikrotik_agent_session_observations s ON s.tenant_id=c.tenant_id AND s.router_id=c.router_id
          AND s.customer_id=c.id AND s.username=c.username AND s.session_id=c.last_session_id CROSS JOIN clock
        WHERE s.active=1 AND trim(s.incarnation)<>'' AND typeof(s.uptime_seconds)='integer' AND s.uptime_seconds BETWEEN 0 AND 315576000
          AND s.observed_at_ms BETWEEN clock.now_ms-300000 AND clock.now_ms
          AND (c.transition_at_ms IS NULL OR s.observed_at_ms+1>=c.transition_at_ms)
          AND s.observed_at_ms-s.uptime_seconds*1000>0
      `,
    ];
    for (const query of queries) {
      try {
        const found:{success?:boolean;results?:UptimeRow[]} = await db.prepare(query).bind(now,...onlineIds,...scopeArgs).all<UptimeRow>();
        if (found.success===false || !Array.isArray(found.results)) continue;
        for (const row of found.results) {
          const id=Number(row.customer_id),start=Math.round(Number(row.started_at_ms)),seen=Math.round(Number(row.observed_at_ms));
          if (!result.has(id) || !Number.isSafeInteger(start) || start<=0 || start>seen || seen>now || seen<now-300000) continue;
          if (!starts.has(id) || seen>=Math.round(Number(starts.get(id)!.observed_at_ms))) starts.set(id,{customer_id:id,started_at_ms:start,observed_at_ms:seen});
        }
      } catch { /* Missing optional uptime data leaves the truthful Online fallback. */ }
    }
    for (const [id,row] of starts) {
      const previous=result.get(id)!;
      result.set(id,{...previous,state:"connected",lastConnectedAt:previous.lastConnectedAt ?? new Date(row.observed_at_ms).toISOString(),
        lastDisconnectedAt:null,currentSessionStartedAt:new Date(row.started_at_ms).toISOString()});
    }
  }
  return result;
}

export type ClientRatePoint = { sampled_at:string; download_bps:number|null; upload_bps:number|null };
export type ClientNetworkObservation = {
  live_pppoe_ip: string | null;
  live_pppoe_mac?: string | null;
  ip_state: "waiting" | "live" | "stale" | "offline" | "ambiguous" | "unavailable";
  ip_checked_at: string | null;
  upload_bps: number | null;
  download_bps: number | null;
  rate_sampled_at: string | null;
  allocated_ip: string | null;
  rate_history?: ClientRatePoint[];
};
type SessionRow = {
  id: number; customer_id: number; remote_ip: string | null; caller_id: string | null; session_id: string;
  status: string; ended_at: string | null; started_at: string; last_seen_at: string;
  fresh_count: number; connection_status: string | null; last_checked_at: string | null;
  last_session_id: string | null;
};
type UsageRow = {
  session_row_id: number; sampled_at: string; upload_bytes_total: number;
  download_bytes_total: number; sample_rank: number;
};
const emptyObservation = (): ClientNetworkObservation => ({
  live_pppoe_ip: null, ip_state: "waiting", ip_checked_at: null,
  upload_bps: null, download_bps: null, rate_sampled_at: null, allocated_ip: null,
});
function timestamp(value: string | null) {
  if (!value) return NaN;
  const iso = value.trim().replace(" ", "T");
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : iso + "Z");
}

// Keep search and the roster on exactly the same scoped session identity and
// latest-session selection. Only trusted, internally constructed SQL fragments
// are passed here; all search values and staff IDs use D1 bindings.
function matchedSessionsSql(customerCondition: string, scope: string) {
  return `WITH matched AS (
        SELECT s.id,s.customer_id,s.remote_ip,s.caller_id,s.session_id,s.status,s.ended_at,s.started_at,s.last_seen_at,
          ccs.connection_status,ccs.last_checked_at,ccs.last_session_id,
          ROW_NUMBER() OVER(PARTITION BY c.id ORDER BY julianday(s.last_seen_at) DESC,s.id DESC) AS session_rank,
          SUM(CASE WHEN s.status='active' AND s.ended_at IS NULL
            AND julianday(s.last_seen_at) BETWEEN julianday('now','-5 minutes') AND julianday('now')
            THEN 1 ELSE 0 END) OVER(PARTITION BY c.id) AS fresh_count
        FROM customers c LEFT JOIN packages p ON p.id=c.package_id
        JOIN erp_mikrotik_routers er ON er.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND er.is_active=1
        JOIN network_ingest_routers ir ON ir.mikrotik_router_id=er.id AND ir.is_active=1
        JOIN network_pppoe_sessions s ON s.router_id=ir.id AND s.customer_id=c.id
          AND lower(trim(s.pppoe_username))=lower(trim(c.username))
        LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id
        WHERE ${customerCondition} AND c.archived_at IS NULL
          AND lower(COALESCE(c.protocol_type,''))='pppoe' AND trim(COALESCE(c.username,''))<>''
          AND NOT EXISTS(SELECT 1 FROM customers other LEFT JOIN packages op ON op.id=other.package_id
            WHERE other.id<>c.id AND other.archived_at IS NULL
              AND lower(COALESCE(other.protocol_type,''))='pppoe'
              AND lower(trim(other.username))=lower(trim(c.username))
              AND COALESCE(other.mikrotik_router_id,op.mikrotik_router_id)=er.id)
          AND NOT EXISTS(SELECT 1 FROM customer_network_devices conflicting_device
            WHERE conflicting_device.customer_id=c.id AND conflicting_device.status!='retired'
              AND conflicting_device.router_id IS NOT NULL AND conflicting_device.router_id<>er.id)
          ${scope}
      ) SELECT * FROM matched WHERE session_rank=1`;
}
function sessionState(row: SessionRow, now: number): ClientNetworkObservation["ip_state"] {
  const seen = timestamp(row.last_seen_at), checked = timestamp(row.last_checked_at);
  if (!Number.isFinite(seen) || seen > now || seen < now - 300_000) return "stale";
  if (row.status !== "active" || row.ended_at !== null ||
      (checked >= seen && checked <= now && (row.connection_status === "offline" || row.connection_status === "unknown" ||
      (row.connection_status === "online" && row.last_session_id && row.last_session_id !== row.session_id)))) return "offline";
  if (Number(row.fresh_count) !== 1) return "ambiguous";
  return row.remote_ip?.trim() ? "live" : "waiting";
}

type SessionSearch = { kind: "ip" | "mac"; value: string };
function normalizedMac(value: string) {
  return value.trim().replace(/[:\- ]/g, "").toUpperCase();
}
export function parseSessionSearch(value: string, allowMac: boolean): SessionSearch | null {
  const input = value.trim();
  if (allowMac && /^(?:[0-9a-f]{12}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2})$/i.test(input))
    return { kind: "mac", value: normalizedMac(input) };
  const parts = input.split(".");
  if (parts.length === 4 && parts.every(part => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255))
    return { kind: "ip", value: input };
  // Exact textual IPv6 match (case-insensitive), not a subnet or destination.
  if (input.includes(":") && /^[0-9a-f:.]+$/i.test(input)) {
    try { new URL("http://[" + input + "]/"); return { kind: "ip", value: input.toLowerCase() }; }
    catch { /* Not an IP literal. */ }
  }
  return null;
}

/** Search only candidates with a fresh matching address, then reapply the
 * same complete session/username/router identity and ambiguity checks as
 * the roster. Never search saved IP allocations, flow logs or retired devices.
 */
export async function findVerifiedSessionCustomers(
  db: D1Database, search: SessionSearch, actor: { staffId: number; allBranches: boolean }, now = Date.now(),
) {
  const scope = actor.allBranches ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = actor.allBranches ? [] : [actor.staffId];
  const valueMatch = search.kind === "ip" ? "lower(trim(remote_ip))=?" :
    "replace(replace(replace(upper(trim(caller_id)),':',''),'-',''),' ','')=?";
  try {
    const candidate = `c.id IN (SELECT customer_id FROM network_pppoe_sessions
      WHERE ${valueMatch} AND status='active' AND ended_at IS NULL
        AND julianday(last_seen_at) BETWEEN julianday('now','-5 minutes') AND julianday('now'))`;
    const result = await db.prepare(matchedSessionsSql(candidate,scope)).bind(search.value,...scopeArgs).all<SessionRow>();
    const ids = (result.results || []).filter(row => {
      const state = sessionState(row,now);
      if (state !== "live" && state !== "waiting") return false;
      return search.kind === "ip" ? row.remote_ip?.trim().toLowerCase() === search.value :
        normalizedMac(row.caller_id || "") === search.value;
    }).map(row => Number(row.customer_id)).filter(id => Number.isSafeInteger(id) && id > 0);
    return { available: true, ids: [...new Set(ids)] };
  } catch { return { available: false, ids: [] as number[] }; }
}

/** Read existing accounting only. IDs come from the authorized roster, never a
 * request-supplied subscriber/IP. Recheck scope and current identity so old
 * misattributed accounting cannot expose another router's subscriber address.
 */
export async function loadClientNetworkObservations(
  db: D1Database, customerIds: number[], actor: { staffId: number; allBranches: boolean },
  canViewAllocatedIp: boolean, now = Date.now(), includeHistory = false, includeCallerMac = false,
) {
  const ids = [...new Set(customerIds)].filter(id => Number.isSafeInteger(id) && id > 0);
  const observations = new Map(ids.map(id => [id, emptyObservation()]));
  const availability = { sessions: true, usage: true, allocations: true };
  const scope = actor.allBranches ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = actor.allBranches ? [] : [actor.staffId];
  // Leave room for the scope bind under D1's 100-parameter limit.
  for (let offset = 0; offset < ids.length; offset += 90) {
    const batch = ids.slice(offset, offset + 90);
    const marks = batch.map(() => "?").join(",");
    const liveSessions: SessionRow[] = [];
    try {
      const result = await db.prepare(matchedSessionsSql(`c.id IN (${marks})`, scope)).bind(...batch, ...scopeArgs).all<SessionRow>();
      for (const row of result.results || []) {
        const item = observations.get(Number(row.customer_id));
        if (!item) continue;
        item.ip_checked_at = row.last_seen_at;
        item.ip_state = sessionState(row, now);
        if (item.ip_state === "live" || item.ip_state === "waiting") {
          // Subscriber address only; never substitute a saved allocation.
          item.live_pppoe_ip = row.remote_ip?.trim() || null;
          if (includeCallerMac) {
            const mac = normalizedMac(row.caller_id || "");
            if (/^[0-9A-F]{12}$/.test(mac)) item.live_pppoe_mac = mac.match(/../g)!.join(":");
          }
          liveSessions.push(row);
        }
      }
    } catch {
      availability.sessions = false;
      for (const id of batch) observations.get(id)!.ip_state = "unavailable";
    }

    if (liveSessions.length) {
      try {
        const sessionIds = liveSessions.map(row => row.id);
        const result = await db.prepare(`WITH ranked AS (
          SELECT s.id AS session_row_id,u.sampled_at,u.upload_bytes_total,u.download_bytes_total,
            ROW_NUMBER() OVER(PARTITION BY s.id ORDER BY julianday(u.sampled_at) DESC,u.id DESC) AS sample_rank
          FROM network_pppoe_sessions s JOIN network_pppoe_usage_samples u
            ON u.router_id=s.router_id AND u.session_id=s.session_id AND u.customer_id=s.customer_id
              AND lower(trim(u.pppoe_username))=lower(trim(s.pppoe_username))
          WHERE s.id IN (${sessionIds.map(() => "?").join(",")})
            AND julianday(u.sampled_at)>=julianday('now','-8 minutes')
        ) SELECT * FROM ranked WHERE sample_rank<=${includeHistory?32:2}`).bind(...sessionIds).all<UsageRow>();
        for (const session of liveSessions) {
          const samples = ((result.results || []) as UsageRow[]).filter(row => Number(row.session_row_id) === Number(session.id));
          const item = observations.get(Number(session.customer_id))!;
          const measuredPair=(latest:UsageRow|undefined,previous:UsageRow|undefined)=>{
            if(!latest||!previous)return null;
            const end=timestamp(latest.sampled_at),start=timestamp(previous.sampled_at),elapsed=(end-start)/1000;
            const counters=[latest.upload_bytes_total,latest.download_bytes_total,previous.upload_bytes_total,previous.download_bytes_total].map(Number);
            if(!(end<=now&&end<=timestamp(session.last_seen_at)&&start>=timestamp(session.started_at)&&elapsed>=1&&elapsed<=180)
              ||counters.some(value=>!Number.isSafeInteger(value)||value<0)||counters[0]<counters[2]||counters[1]<counters[3])return null;
            return {sampled_at:latest.sampled_at,upload_bps:(counters[0]-counters[2])*8/elapsed,download_bps:(counters[1]-counters[3])*8/elapsed};
          };
          const latest=samples.find(row=>Number(row.sample_rank)===1),previous=samples.find(row=>Number(row.sample_rank)===2);
          const current=measuredPair(latest,previous);
          if(current&&timestamp(current.sampled_at)>=now-180_000){
            item.upload_bps=current.upload_bps;item.download_bps=current.download_bps;item.rate_sampled_at=current.sampled_at;
          }
          if(includeHistory){
            const ordered=samples.filter(row=>timestamp(row.sampled_at)<=now).sort((a,b)=>timestamp(a.sampled_at)-timestamp(b.sampled_at));
            // A missing/invalid interval stays a gap, never a zero or interpolated rate.
            item.rate_history=ordered.slice(1).map((sample,index)=>measuredPair(sample,ordered[index])||{sampled_at:sample.sampled_at,upload_bps:null,download_bps:null});
          }
        }
      } catch { availability.usage = false; }
    }

    // Phase 1 saved allocations remain admin-only and explicitly separate from
    // observed PPP addresses. Optional schema failure does not break monitoring.
    if (canViewAllocatedIp) {
      try {
        const result = await db.prepare(`SELECT c.id,COALESCE(
          (SELECT d.ip_address FROM customer_network_devices d WHERE d.customer_id=c.id
            AND d.status!='retired' AND trim(COALESCE(d.ip_address,''))<>'' ORDER BY d.updated_at DESC,d.id DESC LIMIT 1),
          (SELECT a.ip_address FROM ip_address_allocations a WHERE a.customer_id=c.id
            AND a.status='allocated' ORDER BY a.id DESC LIMIT 1)) AS allocated_ip
          FROM customers c WHERE c.id IN (${marks}) AND c.archived_at IS NULL ${scope}`)
          .bind(...batch, ...scopeArgs).all<{ id: number; allocated_ip: string | null }>();
        for (const row of result.results || []) observations.get(Number(row.id))!.allocated_ip = row.allocated_ip;
      } catch { availability.allocations = false; }
    }
  }
  return { observations, availability };
}
