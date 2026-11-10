-- Advance-payment ledger schema, additive only. Apply after staging validation.
-- All monetary values are nonnegative integer paisa; no legacy data is altered.
-- A provider transaction reference is unique per provider, preventing duplicate receipts.
CREATE TABLE IF NOT EXISTS customer_advance_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  provider TEXT NOT NULL,
  provider_reference TEXT NOT NULL,
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT,
  approved_by INTEGER,
  UNIQUE(provider, provider_reference)
);
CREATE INDEX IF NOT EXISTS idx_advance_receipts_customer_status
  ON customer_advance_receipts(customer_id,status);
CREATE TABLE IF NOT EXISTS customer_advance_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id INTEGER NOT NULL REFERENCES customer_advance_receipts(id),
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER,
  UNIQUE(receipt_id, invoice_id)
);
CREATE INDEX IF NOT EXISTS idx_advance_allocations_invoice
  ON customer_advance_allocations(invoice_id);
-- Application must enforce in a single D1 transaction/batch:
-- 1. Receipt is approved and belongs to invoice customer.
-- 2. SUM(allocations per receipt) + new allocation <= receipt amount.
-- 3. SUM(allocations per invoice) + new allocation <= outstanding invoice.
-- 4. Authorization, audit event, and idempotency key are checked.
-- Do not expose settlement writes until these invariants are implemented.
