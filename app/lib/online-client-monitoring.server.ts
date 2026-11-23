import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

export type ClientRatePoint = { sampled_at:string; download_bps:number|null; upload_bps:number|null };
export type ClientNetworkObservation = {
  live_pppoe_ip: string | null;
  ip_state: "waiting" | "live" | "stale" | "offline" | "ambiguous" | "unavailable";
  ip_checked_at: string | null;
  upload_bps: number | null;
  download_bps: number | null;
  rate_sampled_at: string | null;
  allocated_ip: string | null;
  rate_history?: ClientRatePoint[];
};
type SessionRow = {
  id: number; customer_id: number; remote_ip: string | null; session_id: string;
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

/** Read existing accounting only. IDs come from the authorized roster, never a
 * request-supplied subscriber/IP. Recheck scope and current identity so old
 * misattributed accounting cannot expose another router's subscriber address.
 */
export async function loadClientNetworkObservations(
  db: D1Database, customerIds: number[], actor: { staffId: number; allBranches: boolean },
  canViewAllocatedIp: boolean, now = Date.now(), includeHistory = false,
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
      const result = await db.prepare(`WITH matched AS (
        SELECT s.id,s.customer_id,s.remote_ip,s.session_id,s.status,s.ended_at,s.started_at,s.last_seen_at,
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
        WHERE c.id IN (${marks}) AND c.archived_at IS NULL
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
      ) SELECT * FROM matched WHERE session_rank=1`).bind(...batch, ...scopeArgs).all<SessionRow>();
      for (const row of result.results || []) {
        const item = observations.get(Number(row.customer_id));
        if (!item) continue;
        const seen = timestamp(row.last_seen_at), checked = timestamp(row.last_checked_at);
        item.ip_checked_at = row.last_seen_at;
        if (!Number.isFinite(seen) || seen > now || seen < now - 300_000) {
          item.ip_state = "stale";
        } else if (row.status !== "active" || row.ended_at !== null ||
          (checked >= seen && checked <= now && (row.connection_status === "offline" || row.connection_status === "unknown" ||
            (row.connection_status === "online" && row.last_session_id && row.last_session_id !== row.session_id)))) {
          item.ip_state = "offline";
        } else if (Number(row.fresh_count) !== 1) {
          item.ip_state = "ambiguous";
        } else {
          // remote_ip in PPP accounting means the subscriber address, never an
          // internet destination IP. Never substitute a saved allocation here.
          item.live_pppoe_ip = row.remote_ip?.trim() || null;
          item.ip_state = item.live_pppoe_ip ? "live" : "waiting";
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
