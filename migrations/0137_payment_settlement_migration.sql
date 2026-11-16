-- JupiterBD payment_settlement_migration.sql — additive D1 migration 0137.
-- NEVER change existing customers/invoices/payments/webhooks/tokens or ledger history.
-- pgw_settlements handles POP gateway payout reconciliation and is preserved.
CREATE TABLE IF NOT EXISTS payment_gateway_settlement_modes (
  gateway TEXT PRIMARY KEY CHECK(gateway IN ('bkash','nagad','rocket','sslcommerz','manual_send_money','cash')),
  settlement_mode TEXT NOT NULL DEFAULT 'manual'
    CHECK(settlement_mode IN ('auto','manual')),
  updated_by INTEGER REFERENCES staff(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO payment_gateway_settlement_modes(gateway,settlement_mode) VALUES
 ('bkash','manual'),('nagad','manual'),('rocket','manual'),
 ('sslcommerz','manual'),('manual_send_money','manual'),('cash','manual');

-- A settlement is not a competing payment ledger: payment_id references the
-- existing payments table. Historical payments remain unchanged.
CREATE TABLE IF NOT EXISTS payment_settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  branch_id INTEGER REFERENCES branches(id) ON DELETE RESTRICT,
  pop_id INTEGER REFERENCES pops(id) ON DELETE RESTRICT,
  gateway TEXT NOT NULL CHECK(gateway IN ('bkash','nagad','rocket','sslcommerz','manual_send_money','cash')),
  settlement_mode TEXT NOT NULL CHECK(settlement_mode IN ('auto','manual')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','auto_settled','manual_settled','rejected')),
  amount REAL NOT NULL CHECK(amount>0 AND amount<=100000000),
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK(currency='BDT'),
  sender_number TEXT,
  transaction_id TEXT,
  verification_source TEXT,
  verified_at TEXT,
  requested_by INTEGER REFERENCES staff(id),
  approved_by INTEGER REFERENCES staff(id),
  approved_at TEXT,
  rejected_by INTEGER REFERENCES staff(id),
  rejected_at TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payment_settlements_status_branch
 ON payment_settlements(status,branch_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_settlements_customer
 ON payment_settlements(customer_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_settlements_gateway_transaction
 ON payment_settlements(gateway,transaction_id)
 WHERE transaction_id IS NOT NULL AND trim(transaction_id)<>'';

-- All legacy payments remain untouched; an admin can review them in the
-- settlement queue without a blind branch assignment.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('billing.collect','billing','collect','Approve or reject verified pending settlement records within assigned branch/POP'),
 ('payments.settlement.settings','payments','settlement_settings','Choose payment gateway settlement mode'),
 ('payments.settlement.view','payments','settlement_view','View scoped payment settlements');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin')
 AND p.permission_key IN ('billing.collect','payments.settlement.settings','payments.settlement.view');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key='manager'
 AND p.permission_key IN ('billing.collect','payments.settlement.view');
