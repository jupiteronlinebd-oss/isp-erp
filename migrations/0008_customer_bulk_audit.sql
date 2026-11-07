CREATE TABLE IF NOT EXISTS customer_bulk_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_staff_id INTEGER,
  actor_name TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('set-status','set-box','assign-employee','extend-expiry')),
  summary TEXT NOT NULL,
  target_ids_json TEXT NOT NULL,
  affected_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_bulk_audit_created ON customer_bulk_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_bulk_audit_actor ON customer_bulk_audit(actor_staff_id,created_at DESC);
