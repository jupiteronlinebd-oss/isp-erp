-- Merchant API credentials are encrypted by the Worker before D1 storage.
-- Never migrate or overwrite legacy merchant secrets or webhook settings.
CREATE TABLE IF NOT EXISTS payment_merchant_accounts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 provider TEXT NOT NULL,
 account_name TEXT NOT NULL,
 branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
 pop_id INTEGER REFERENCES pops(id) ON DELETE RESTRICT,
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 merchant_id TEXT NOT NULL,
 api_base_url TEXT,
 encrypted_credentials TEXT NOT NULL,
 encryption_iv TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','verified','disabled')),
 updated_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payment_merchant_accounts_scope ON payment_merchant_accounts(provider,branch_id,pop_id);
