-- Additive desired-state queue, independent of customer.status and all billing records.
-- Migration must be applied before enabling API routes. No existing rows are changed.
CREATE TABLE IF NOT EXISTS customer_connection_control (
 customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
 desired_state TEXT NOT NULL CHECK (desired_state IN ('on','off')),
 sync_state TEXT NOT NULL DEFAULT 'pending' CHECK (sync_state IN ('pending','failed','synced')),
 version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
 requested_by_staff_id INTEGER,
 requested_at TEXT NOT NULL DEFAULT (datetime('now')),
 last_attempt_at TEXT,
 last_synced_at TEXT,
 last_synced_state TEXT CHECK (last_synced_state IN ('on','off')),
 last_error TEXT,
 next_retry_at TEXT,
 retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0)
);
CREATE INDEX IF NOT EXISTS idx_customer_connection_control_queue
 ON customer_connection_control(sync_state,next_retry_at,requested_at);
CREATE TABLE IF NOT EXISTS customer_connection_control_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 version INTEGER NOT NULL,
 actor_staff_id INTEGER,
 router_id INTEGER,
 previous_desired_state TEXT,
 desired_state TEXT NOT NULL CHECK (desired_state IN ('on','off')),
 action TEXT NOT NULL CHECK (action IN ('requested','synced','failed')),
 detail TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(customer_id,version,action)
);
CREATE INDEX IF NOT EXISTS idx_customer_connection_audit_customer
 ON customer_connection_control_audit(customer_id,created_at);
