/**
 * Five-year retention for verified operational, network, usage, and audit logs.
 * Financial accounting records (invoices, payments, ledger and reconciliation)
 * are deliberately excluded and retained for the lifetime of the ERP.
 * Monthly BTRC DIS snapshots are retained for five years.
 */
const RETENTION_DAYS = 1825;
const CHUNK_SIZE = 500;
const MAX_CHUNKS_PER_TABLE = 10;

type RetentionDb = {
  prepare(sql: string): {
    run(): Promise<{ meta?: { changes?: number } }>;
  };
};

// Table and timestamp columns verified against the repository migrations.
const RETENTION_TABLES: Array<{ table: string; column: string }> = [
  { table: "network_ingest_events", column: "received_at" },
  { table: "network_traffic_samples", column: "source_timestamp" },
  { table: "network_router_telemetry", column: "received_at" },
  // Ping samples are preserved indefinitely for Packet Loss History and PDF verification.
  // Do not delete them as part of the five-year operational-log cleanup.
  { table: "network_router_link_events", column: "source_timestamp" },
  // Staff login and attendance records are retained for the private security archive.
  { table: "customer_audit_logs", column: "created_at" },
  { table: "customer_nid_staff_access_logs", column: "created_at" },
  { table: "customer_bulk_audit", column: "created_at" },
  { table: "jos_ai_audit_logs", column: "created_at" },
  // Never delete staff GPS events without verified archive and approved retention policy.
  { table: "network_pppoe_sessions", column: "started_at" },
  { table: "network_pppoe_usage_samples", column: "sampled_at" },
  { table: "network_flow_records", column: "last_seen_at" },
  { table: "network_nat_mappings", column: "mapping_started_at" },
  { table: "network_dns_activity_records", column: "queried_at" },
  { table: "btrc_dis_monthly_reports", column: "generated_at" }
];

export async function runFiveYearRetentionCleanup(db: RetentionDb) {
  const deleted: Record<string, number> = {};
  for (const item of RETENTION_TABLES) {
    let total = 0;
    for (let chunk = 0; chunk < MAX_CHUNKS_PER_TABLE; chunk++) {
      const sql = 'DELETE FROM "' + item.table + '" WHERE rowid IN (' +
        'SELECT rowid FROM "' + item.table + '" WHERE datetime("' + item.column +
        '") < datetime(\'now\',\'-1825 days\') ORDER BY datetime("' + item.column +
        '") LIMIT ' + CHUNK_SIZE + ')';
      const result = await db.prepare(sql).run();
      const count = Number(result.meta?.changes || 0);
      total += count;
      if (count < CHUNK_SIZE) break;
    }
    deleted[item.table] = total;
  }
  return { retention_days: RETENTION_DAYS, retention_years: 5, deleted };
}

// Only the new IPAM observations and mapping/configuration audit use the 90-day policy.
export async function compactIpamReceipts(db:D1Database){
  // Read oldest first. Grouped JSON has at most 256 number/timestamp pairs in a /24.
  const window="SELECT id FROM network_ingest_events WHERE ipam_hosts IS NOT NULL AND received_at<datetime('now','-16 minutes') ORDER BY received_at,id LIMIT 128";
  const frozen=await db.prepare(window).all<{id:number}>();
  if(!frozen.results.length)return 0;
  const ids=JSON.stringify(frozen.results.map(r=>r.id));
  // Deterministic per-IP maxima tolerate concurrent jobs and delayed heartbeats.
  const group=db.prepare(`WITH latest AS (
    SELECT e.router_id,json_extract(e.ipam_hosts,'$[0]')/86400000 day,h.value/256 block,h.value n,max(json_extract(e.ipam_hosts,'$[0]')) at
    FROM network_ingest_events e,json_each(e.ipam_hosts,'$[1]') h WHERE e.id IN (SELECT value FROM json_each(?))
      AND json_extract(e.ipam_hosts,'$[0]')>=unixepoch('now','-90 days')*1000 GROUP BY 1,2,3,4)
    INSERT INTO ipam_daily_presence AS old(router_id,day,block,hosts,last_seen)
    SELECT router_id,day,block,json_group_object(n,at),max(at) FROM latest GROUP BY 1,2,3
    ON CONFLICT(router_id,block,day) DO UPDATE SET last_seen=max(old.last_seen,excluded.last_seen),
      hosts=(SELECT json_group_object(k,stamp) FROM (SELECT key k,max(value) stamp FROM (
        SELECT key,value FROM json_each(old.hosts) UNION ALL SELECT key,value FROM json_each(excluded.hosts)) GROUP BY key))`).bind(ids);
  await db.batch([group,db.prepare("UPDATE network_ingest_events SET ipam_hosts=NULL WHERE ipam_hosts IS NOT NULL AND id IN (SELECT value FROM json_each(?))").bind(ids)]);
  return frozen.results.length;
}
export async function runIpamRetention(db:D1Database) {
  const cutoff="unixepoch('now','-90 days')*1000";
  // If compaction is behind, preserve the evidence and resume on the next scheduled pass.
  await compactIpamReceipts(db);
  if(await db.prepare("SELECT 1 FROM network_ingest_events WHERE ipam_hosts IS NOT NULL AND received_at<datetime('now','-20 minutes') LIMIT 1").first())return;
  const expired=`SELECT rowid,router_id,ip_number FROM ipam_observations WHERE observed_at<${cutoff} ORDER BY observed_at LIMIT ${CHUNK_SIZE}`;
  for(let step=0;step<MAX_CHUNKS_PER_TABLE;step++){
    // At most 90 small day records per candidate plus the uncompressed tail for its router.
    const picked=await db.prepare(`WITH expired AS MATERIALIZED (${expired}),
     tail AS MATERIALIZED (SELECT e.router_id,h.value n,max(json_extract(e.ipam_hosts,'$[0]')) stamp
      FROM (SELECT DISTINCT router_id FROM expired) r JOIN network_ingest_events e ON e.router_id=r.router_id
      AND e.ipam_hosts IS NOT NULL AND e.received_at>=datetime('now','-20 minutes'),json_each(e.ipam_hosts,'$[1]') h GROUP BY 1,2)
     SELECT x.rowid id,max(coalesce(t.stamp,0),coalesce((SELECT max(json_extract(d.hosts,'$."'||x.ip_number||'"'))
       FROM ipam_daily_presence d WHERE d.router_id=x.router_id AND d.block=x.ip_number/256 AND d.day>=${cutoff}/86400000),0)) stamp
     FROM expired x LEFT JOIN tail t ON t.router_id=x.router_id AND t.n=x.ip_number`).all<{id:number;stamp:number}>();
    if(!picked.results.length)break;
    // A new arrival after this read renews expired observations in the ingest UPSERT.
    const ids=JSON.stringify(picked.results);
    await db.batch([db.prepare(`UPDATE ipam_observations AS o SET observed_at=json_extract(p.value,'$.stamp')
       FROM json_each(?) p WHERE o.rowid=json_extract(p.value,'$.id') AND o.observed_at<${cutoff} AND json_extract(p.value,'$.stamp')>=${cutoff}`).bind(ids),
      db.prepare(`DELETE FROM ipam_observations WHERE observed_at<${cutoff} AND rowid IN
       (SELECT json_extract(value,'$.id') FROM json_each(?) WHERE json_extract(value,'$.stamp')<${cutoff})`).bind(ids)]);
    if(picked.results.length<CHUNK_SIZE)break;
  }
  for(const [table,stamp] of [["ipam_audit","created_at"],["ipam_daily_presence","last_seen"]]){
    for(let step=0;step<MAX_CHUNKS_PER_TABLE;step++){
      const result=await db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${stamp}<${cutoff} ORDER BY ${stamp} LIMIT ${CHUNK_SIZE})`).run();
      if(Number(result.meta.changes)<CHUNK_SIZE)break;
    }
  }
}
