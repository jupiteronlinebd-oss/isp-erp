import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

export type ClientRatePoint = { sampled_at:string; download_bps:number|null; upload_bps:number|null };
export type ClientNetworkObservation = {
  live_pppoe_ip: string | null;
  live_pppoe_ipv6?: string | null;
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
  ipv6_address?: string | null;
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
function matchedSessionsSql(customerCondition: string, scope: string, includeIpv6 = false) {
  return `WITH matched AS (
        SELECT s.id,s.customer_id,s.remote_ip,s.caller_id,s.session_id,s.status,s.ended_at,s.started_at,s.last_seen_at,
          ${includeIpv6?"s.ipv6_address,":""}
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
  canViewAllocatedIp: boolean, now = Date.now(), includeHistory = false, includeCallerMac = false, includeIpv6 = false,
) {
  const ids = [...new Set(customerIds)].filter(id => Number.isSafeInteger(id) && id > 0);
  const observations = new Map(ids.map(id => [id, emptyObservation()]));
  const availability = { sessions: true, usage: true, allocations: true };
  const scope = actor.allBranches ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = actor.allBranches ? [] : [actor.staffId];
  // Older databases may not have the IPv6 accounting column. Preserve IPv4 and MAC.
  const hasIpv6 = includeIpv6 && ids.length>0 && await db.prepare("PRAGMA table_info(network_pppoe_sessions)").all<{name:string}>()
    .then(result=>(result.results||[]).some(column=>column.name==="ipv6_address")).catch(()=>false);
  // Leave room for the scope bind under D1's 100-parameter limit.
  for (let offset = 0; offset < ids.length; offset += 90) {
    const batch = ids.slice(offset, offset + 90);
    const marks = batch.map(() => "?").join(",");
    const liveSessions: SessionRow[] = [];
    try {
      const result = await db.prepare(matchedSessionsSql(`c.id IN (${marks})`, scope, hasIpv6)).bind(...batch, ...scopeArgs).all<SessionRow>();
      for (const row of result.results || []) {
        const item = observations.get(Number(row.customer_id));
        if (!item) continue;
        item.ip_checked_at = row.last_seen_at;
        item.ip_state = sessionState(row, now);
        if (item.ip_state === "live" || item.ip_state === "waiting") {
          // Subscriber address only; never substitute a saved allocation.
          item.live_pppoe_ip = row.remote_ip?.trim() || null;
          const ipv6=row.ipv6_address?.trim()||"";
          if (hasIpv6 && ipv6.includes(":") && /^[0-9a-f:.]+$/i.test(ipv6)) {
            try {
              const canonical = new URL("http://["+ipv6+"]/").hostname.slice(1,-1);
              if (canonical !== item.live_pppoe_ip?.toLowerCase()) item.live_pppoe_ipv6=canonical;
            } catch { /* Ignore malformed addresses. */ }
          }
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
