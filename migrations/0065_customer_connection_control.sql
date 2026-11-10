-- Connection control is separate from customer lifecycle status and billing.
-- Additive only: existing customers, invoices, payments and telemetry remain unchanged.
CREATE TABLE IF NOT EXISTS customer_connection_control (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
  desired_state TEXT NOT NULL CHECK (desired_state IN ('on','off')),
  sync_state TEXT NOT NULL DEFAULT 'pending' CHECK (sync_state IN ('pending','synced','failed')),
  last_synced_state TEXT CHECK (last_synced_state IN ('on','off')),
  requested_by_staff_id INTEGER,
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_attempt_at TEXT,
  last_synced_at TEXT,
  last_error TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_customer_connection_control_pending
ON customer_connection_control(sync_state, requested_at);
CREATE TABLE IF NOT EXISTS customer_connection_control_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  actor_staff_id INTEGER,
  previous_desired_state TEXT,
  desired_state TEXT NOT NULL CHECK (desired_state IN ('on','off')),
  action TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_connection_control_audit_customer
ON customer_connection_control_audit(customer_id, created_at);
