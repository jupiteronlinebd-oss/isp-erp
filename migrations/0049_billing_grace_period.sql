-- Add configurable grace period without changing historical invoices or payments.
ALTER TABLE monthly_billing_settings ADD COLUMN grace_period_days INTEGER NOT NULL DEFAULT 0 CHECK (grace_period_days BETWEEN 0 AND 90);
CREATE TABLE IF NOT EXISTS billing_grace_period_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 scope TEXT NOT NULL CHECK(scope IN ('global','customer')),
 customer_id INTEGER,
 previous_days INTEGER,
 new_days INTEGER NOT NULL CHECK(new_days BETWEEN 0 AND 90),
 changed_by INTEGER NOT NULL,
 changed_by_name TEXT NOT NULL,
 changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_billing_grace_audit_scope ON billing_grace_period_audit(scope,customer_id,changed_at);
CREATE TABLE IF NOT EXISTS customer_billing_grace_overrides (
 customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
 grace_period_days INTEGER NOT NULL CHECK(grace_period_days BETWEEN 0 AND 90),
 updated_by INTEGER NOT NULL,
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO permissions(permission_key, description) VALUES ('billing.grace_period.manage','Manage global and customer billing grace periods');
