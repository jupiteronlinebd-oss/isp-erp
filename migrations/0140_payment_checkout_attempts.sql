-- Future provider checkout attempts; intentionally inert until official adapters are verified.
-- No changes to existing payment, invoice, webhook or gateway tables.
CREATE TABLE IF NOT EXISTS payment_checkout_attempts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 internal_order_id TEXT NOT NULL UNIQUE,
 merchant_account_id INTEGER NOT NULL REFERENCES payment_merchant_accounts(id) ON DELETE RESTRICT,
 gateway TEXT NOT NULL,
 customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
 invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 currency TEXT NOT NULL DEFAULT 'BDT' CHECK(currency='BDT'),
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','initiated','pending','verified','settled','failed','cancelled','expired','review')),
 provider_transaction_id TEXT,
 verified_at TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_checkout_provider_tx ON payment_checkout_attempts(gateway,provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_checkout_invoice_status ON payment_checkout_attempts(invoice_id,status);
CREATE TABLE IF NOT EXISTS payment_checkout_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 attempt_id INTEGER NOT NULL REFERENCES payment_checkout_attempts(id) ON DELETE RESTRICT,
 event_key TEXT NOT NULL,
 event_type TEXT NOT NULL,
 evidence_digest TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(attempt_id,event_key)
);
