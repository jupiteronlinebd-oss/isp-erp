-- Additive discount policy schema. Staging validation required before applying to production.
-- No historical invoice, payment or customer records are updated.
CREATE TABLE IF NOT EXISTS customer_billing_discounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  discount_type TEXT NOT NULL CHECK(discount_type IN ('fixed','percent')),
  discount_value_paisa INTEGER,
  discount_percent REAL,
  starts_on TEXT NOT NULL,
  ends_on TEXT,
  reason TEXT NOT NULL CHECK(length(trim(reason)) > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','revoked')),
  created_by INTEGER NOT NULL,
  approved_by INTEGER,
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((discount_type='fixed' AND discount_value_paisa IS NOT NULL AND discount_value_paisa >= 0 AND discount_percent IS NULL)
     OR (discount_type='percent' AND discount_percent IS NOT NULL AND discount_percent >= 0 AND discount_percent <= 100 AND discount_value_paisa IS NULL)),
  CHECK(ends_on IS NULL OR ends_on >= starts_on),
  CHECK(status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_customer_billing_discounts_active
  ON customer_billing_discounts(customer_id,status,starts_on,ends_on);
CREATE TABLE IF NOT EXISTS billing_discount_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discount_id INTEGER NOT NULL REFERENCES customer_billing_discounts(id),
  actor_staff_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_billing_discount_audit_logs_discount
  ON billing_discount_audit_logs(discount_id,created_at);

-- Exactly one terminal decision audit entry per discount, including on retried requests.
CREATE UNIQUE INDEX IF NOT EXISTS idx_discount_single_terminal_decision
 ON billing_discount_audit_logs(discount_id)
 WHERE action IN ('approved','rejected');

-- Explicit permission registration. Role grants remain opt-in; no automatic staff escalation.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description)
VALUES('invoices.discount.approve','billing','approve','Approve or reject customer billing discounts');
