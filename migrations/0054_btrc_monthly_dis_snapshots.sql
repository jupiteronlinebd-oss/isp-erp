-- Immutable monthly BTRC DIS snapshots, generated from verified PPPoE session overlap.
CREATE TABLE IF NOT EXISTS btrc_dis_monthly_reports (
  report_month TEXT PRIMARY KEY,
  period_start_utc TEXT NOT NULL,
  period_end_utc TEXT NOT NULL,
  generated_at TEXT NOT NULL DEFAULT (datetime('now')),
  subscriber_count INTEGER NOT NULL DEFAULT 0 CHECK(subscriber_count >= 0),
  session_count INTEGER NOT NULL DEFAULT 0 CHECK(session_count >= 0),
  source TEXT NOT NULL DEFAULT 'network_pppoe_sessions',
  report_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'generated' CHECK(status IN ('generated','needs_review'))
);
CREATE INDEX IF NOT EXISTS idx_btrc_dis_monthly_generated ON btrc_dis_monthly_reports(generated_at DESC);
