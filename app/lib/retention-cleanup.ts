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
