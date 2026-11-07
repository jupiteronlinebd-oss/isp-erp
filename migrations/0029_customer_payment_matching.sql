-- Secure customer payment matching and auditable reassignment.
-- Additive only: existing invoices, payments and ledger rows are preserved.
ALTER TABLE payments ADD COLUMN entered_customer_code TEXT;
ALTER TABLE payments ADD COLUMN payer_name TEXT;
ALTER TABLE payments ADD COLUMN payer_phone TEXT;

CREATE TABLE IF NOT EXISTS payment_reference_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  normalized_reference TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL CHECK(source_type IN ('payment','unmatched_payment')),
  source_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_type,source_id)
);

CREATE TABLE IF NOT EXISTS unmatched_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_number TEXT NOT NULL UNIQUE,
  entered_customer_code TEXT NOT NULL,
  payer_name TEXT,
  payer_phone TEXT,
  amount REAL NOT NULL CHECK(amount > 0),
  payment_method TEXT NOT NULL,
  transaction_reference TEXT,
  payment_date TEXT NOT NULL DEFAULT (datetime('now')),
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK(status IN ('unmatched','assigned_pending','resolved','voided')),
  assigned_customer_id INTEGER REFERENCES customers(id) ON DELETE RESTRICT,
  assigned_invoice_id INTEGER REFERENCES invoices(id) ON DELETE RESTRICT,
  created_by INTEGER REFERENCES staff(id),
  assigned_by INTEGER REFERENCES staff(id),
  assigned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_unmatched_payments_status_date
  ON unmatched_payments(status,payment_date DESC);
CREATE INDEX IF NOT EXISTS idx_unmatched_payments_code
  ON unmatched_payments(entered_customer_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unmatched_payment_reference
  ON unmatched_payments(transaction_reference)
  WHERE transaction_reference IS NOT NULL AND trim(transaction_reference)<>'';

CREATE TABLE IF NOT EXISTS payment_reassignment_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_number TEXT NOT NULL UNIQUE,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  source_customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  source_invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  target_customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  target_invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  amount REAL NOT NULL CHECK(amount > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','rejected','cancelled')),
  requested_by INTEGER NOT NULL REFERENCES staff(id),
  reviewed_by INTEGER REFERENCES staff(id),
  reviewed_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(source_customer_id <> target_customer_id),
  CHECK(reviewed_by IS NULL OR reviewed_by <> requested_by)
);
CREATE INDEX IF NOT EXISTS idx_payment_reassign_status
  ON payment_reassignment_requests(status,created_at ASC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_reassign_pending_unique
  ON payment_reassignment_requests(payment_id) WHERE status='pending';

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('payments.unmatched.view','payments','unmatched_view','View unmatched customer payments'),
 ('payments.unmatched.assign','payments','unmatched_assign','Assign unmatched payments to a customer invoice'),
 ('payments.reassign.request','payments','reassign_request','Request reassignment of an approved customer payment'),
 ('payments.reassign.approve','payments','reassign_approve','Approve or reject customer payment reassignment');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON
 (r.role_key='admin' AND p.permission_key IN ('payments.unmatched.view','payments.unmatched.assign','payments.reassign.request','payments.reassign.approve')) OR
 (r.role_key='super_admin' AND p.permission_key IN ('payments.unmatched.view','payments.unmatched.assign','payments.reassign.request','payments.reassign.approve')) OR
 (r.role_key='manager' AND p.permission_key IN ('payments.unmatched.view','payments.unmatched.assign','payments.reassign.request','payments.reassign.approve')) OR
 (r.role_key='accounts' AND p.permission_key IN ('payments.unmatched.view','payments.reassign.request'));

-- Backfill existing transaction references so new receipts cannot reuse them.
INSERT OR IGNORE INTO payment_reference_registry(normalized_reference,source_type,source_id)
SELECT lower(trim(reference)),'payment',CAST(id AS TEXT)
FROM payments WHERE reference IS NOT NULL AND trim(reference)<>'';

-- Protect invoice limits at the database boundary, including concurrent pending entries.
CREATE TRIGGER IF NOT EXISTS trg_payment_insert_not_over_invoice
BEFORE INSERT ON payments
WHEN NEW.payment_status IN ('pending','completed')
 AND (
   COALESCE((SELECT SUM(amount) FROM payments
     WHERE invoice_id=NEW.invoice_id AND payment_status IN ('pending','completed')),0)
   + NEW.amount
 ) > COALESCE((SELECT amount FROM invoices WHERE id=NEW.invoice_id),0) + 0.00001
BEGIN
  SELECT RAISE(ABORT, 'Payment entries cannot exceed invoice amount');
END;

-- Reassignment inserts a replacement completed payment only after the original
-- has been reversed in the same D1 batch. This trigger checks that the invoice
-- is still underpaid at insert time, not only when the request was created.
