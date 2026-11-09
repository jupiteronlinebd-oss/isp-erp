/**
 * Global three-year retention for operational, network, accounting-ingest and audit logs.
 * Core customer, invoice, payment and ledger records are intentionally excluded.
 * Deletes are chunked so the daily Worker job stays bounded.
 */
const RETENTION_DAYS = 1095;
const CHUNK_SIZE = 500;
const MAX_CHUNKS_PER_TABLE = 10;

type RetentionDb = {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<{ meta?: { changes?: number } }>;
    };
  };
};

const RETENTION_TABLES: Array<{ table: string; column: string }> = [
  { table: "system_logs", column: "created_at" },
  { table: "network_monitoring", column: "checked_at" },
  { table: "pon_power_logs", column: "checked_at" },
  { table: "bandwidth_sessions", column: "created_at" },
  { table: "bandwidth_usage", column: "date" },
  { table: "employee_attendance", column: "date" },
  { table: "invoice_generation_runs", column: "created_at" },
  { table: "invoice_notification_queue", column: "created_at" },
  { table: "network_pppoe_sessions", column: "started_at" },
  { table: "network_pppoe_usage_samples", column: "sampled_at" },
  { table: "network_flow_records", column: "last_seen_at" },
  { table: "network_nat_mappings", column: "mapping_started_at" },
  { table: "network_dns_activity_records", column: "queried_at" },
  { table: "network_accounting_events", column: "received_at" },
  { table: "network_traffic_samples", column: "source_timestamp" },
  { table: "network_ingest_events", column: "received_at" },
  { table: "network_router_ping_samples", column: "source_timestamp" },
  { table: "network_router_link_events", column: "source_timestamp" },
  { table: "staff_login_activity", column: "created_at" },
  { table: "customer_audit_logs", column: "created_at" },
  { table: "customer_nid_staff_access_logs", column: "created_at" },
  { table: "customer_bulk_audit", column: "created_at" },
  { table: "jos_ai_audit_logs", column: "created_at" },
  { table: "hrm_attendance_events", column: "occurred_at" },
  { table: "btrc_dis_monthly_reports", column: "generated_at" }
];

export async function runThreeYearRetentionCleanup(db: RetentionDb) {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86400000).toISOString();
  const deleted: Record<string, number> = {};
  for (const item of RETENTION_TABLES) {
    let total = 0;
    for (let chunk = 0; chunk < MAX_CHUNKS_PER_TABLE; chunk++) {
      const sql = 'DELETE FROM "' + item.table + '" WHERE rowid IN (' +
        'SELECT rowid FROM "' + item.table + '" WHERE "' + item.column +
        '" < ? ORDER BY "' + item.column + '" LIMIT ' + CHUNK_SIZE + ')';
      const result = await db.prepare(sql).bind(cutoff).run();
      const count = Number(result.meta?.changes || 0);
      total += count;
      if (count < CHUNK_SIZE) break;
    }
    deleted[item.table] = total;
  }
  return { retention_days: RETENTION_DAYS, cutoff, deleted };
}
