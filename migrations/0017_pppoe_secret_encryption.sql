-- Encrypted PPPoE credentials. Existing customer records remain unchanged.
ALTER TABLE customers ADD COLUMN pppoe_secret_ciphertext TEXT;
CREATE TABLE IF NOT EXISTS customer_secret_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  actor_staff_id INTEGER,
  action TEXT NOT NULL CHECK (action IN ('secret_set','secret_changed','secret_cleared')),
  secret_fingerprint TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_secret_audit_customer
  ON customer_secret_audit_logs(customer_id, created_at DESC);
