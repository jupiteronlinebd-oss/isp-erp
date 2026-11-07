-- Customer-code matching, unmatched receipts and auditable customer reassignment.
-- Additive only: existing payment and invoice records remain untouched.
ALTER TABLE payments ADD COLUMN payer_name TEXT;
ALTER TABLE payments ADD COLUMN payer_phone TEXT;
ALTER TABLE payments ADD COLUMN entered_customer_code TEXT;

CREATE TABLE IF NOT EXISTS payment_reference_registry (
  reference TEXT PRIMARY KEY COLLATE NOCASE,
  payment_kind TEXT NOT NULL CHECK(payment_kind IN ('matched','unmatched')),
  payment_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO payment_reference_registry(reference,payment_kind,payment_id)
SELECT trim(reference),'matched',id FROM payments
WHERE reference IS NOT NULL AND trim(reference)<>'';

CREATE TABLE IF NOT EXISTS unmatched_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_number TEXT NOT NULL UNIQUE,
  entered_customer_code TEXT NOT NULL,
  payer_name TEXT,
  payer_phone TEXT,
  amount REAL NOT NULL CHECK(amount>0),
  payment_method TEXT NOT NULL,
  transaction_id TEXT,
  reference TEXT,
  notes TEXT,
  payment_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK(payment_status IN ('unmatched','pending','completed','rejected','transferred')),
  received_by INTEGER REFERENCES staff(id),
  assigned_customer_id INTEGER REFERENCES customers(id),
  assigned_invoice_id INTEGER REFERENCES invoices(id),
  approved_by INTEGER REFERENCES staff(id),
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unmatched_reference_unique
  ON unmatched_payments(reference) WHERE reference IS NOT NULL AND trim(reference)<>'';
CREATE INDEX IF NOT EXISTS idx_unmatched_payment_status
  ON unmatched_payments(payment_status,created_at DESC);

CREATE TABLE IF NOT EXISTS payment_reassignment_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_number TEXT NOT NULL UNIQUE,
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  from_customer_id INTEGER NOT NULL REFERENCES customers(id),
  to_customer_id INTEGER NOT NULL REFERENCES customers(id),
  to_invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  amount REAL NOT NULL CHECK(amount>0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','rejected')),
  requested_by INTEGER NOT NULL REFERENCES staff(id),
  approved_by INTEGER REFERENCES staff(id),
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(from_customer_id<>to_customer_id),
  CHECK(approved_by IS NULL OR approved_by<>requested_by)
);
CREATE INDEX IF NOT EXISTS idx_payment_reassignment_status
  ON payment_reassignment_requests(status,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_reassignment_pending_unique
  ON payment_reassignment_requests(payment_id) WHERE status='pending';

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('payments.unmatched.view','payments','unmatched_view','View unmatched payments'),
 ('payments.unmatched.assign','payments','unmatched_assign','Assign unmatched payments'),
 ('payments.transfer.request','payments','transfer_request','Request reassignment of a customer payment');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON
 (r.role_key='accounts' AND p.permission_key IN ('payments.unmatched.view','payments.unmatched.assign','payments.transfer.request')) OR
 (r.role_key='billing_staff' AND p.permission_key IN ('payments.unmatched.view')) OR
 (r.role_key='manager' AND p.permission_key IN ('payments.unmatched.view','payments.unmatched.assign','payments.transfer.request'));
