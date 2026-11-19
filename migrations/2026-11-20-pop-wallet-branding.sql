-- Additive POP (= reseller) financial and white-label foundation.
-- Do not apply to production before reviewed ledger/settlement integration and backup.
-- Existing branches, pops, invoices, payments, finance accounts and device tables remain unchanged.
CREATE TABLE IF NOT EXISTS pop_wallet_accounts (
  pop_id INTEGER PRIMARY KEY REFERENCES pops(id),
  balance_minor INTEGER NOT NULL DEFAULT 0 CHECK(balance_minor >= -9000000000000),
  credit_limit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_limit_minor >= 0),
  parent_pop_id INTEGER REFERENCES pops(id),
  commission_bps INTEGER NOT NULL DEFAULT 0 CHECK(commission_bps BETWEEN 0 AND 10000),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(parent_pop_id IS NULL OR parent_pop_id <> pop_id)
);
-- Immutable wallet movements; UNIQUE source_key is the idempotency boundary.
-- Writes must use an authenticated, scoped, atomic settlement service.
CREATE TABLE IF NOT EXISTS pop_wallet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pop_id INTEGER NOT NULL REFERENCES pops(id),
  source_key TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL CHECK(source_type IN ('funding','renewal','commission','reversal','adjustment')),
  amount_minor INTEGER NOT NULL CHECK(amount_minor <> 0),
  invoice_id INTEGER REFERENCES invoices(id),
  related_pop_id INTEGER REFERENCES pops(id),
  actor_staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS branch_white_label_branding (
  branch_id INTEGER PRIMARY KEY REFERENCES branches(id),
  company_name TEXT NOT NULL,
  support_phone TEXT,
  logo_url TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS pop_white_label_branding (
  pop_id INTEGER PRIMARY KEY REFERENCES pops(id),
  company_name TEXT NOT NULL,
  support_phone TEXT,
  logo_url TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
