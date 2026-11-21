-- Dedicated sandbox-only tables. DEMO records never enter production finance, branch, POP or customer tables.
CREATE TABLE IF NOT EXISTS demo_branches (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')), created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS demo_pops (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 branch_id INTEGER NOT NULL REFERENCES demo_branches(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive'))
);
CREATE TABLE IF NOT EXISTS demo_finance_accounts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 account_type TEXT NOT NULL, branch_id INTEGER NOT NULL REFERENCES demo_branches(id) ON DELETE CASCADE,
 pop_id INTEGER REFERENCES demo_pops(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS demo_finance_ledger_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER NOT NULL REFERENCES demo_finance_accounts(id) ON DELETE CASCADE,
 direction TEXT NOT NULL CHECK(direction IN ('in','out')), amount REAL NOT NULL CHECK(amount>=0),
 reference TEXT NOT NULL UNIQUE, description TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS demo_branch_pop_operations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, demo_key TEXT NOT NULL UNIQUE,
 category TEXT NOT NULL CHECK(category IN ('sms_credit_sale','expense','refund','salary','salary_advance','purchase','inventory_receipt')),
 branch_id INTEGER NOT NULL REFERENCES demo_branches(id) ON DELETE CASCADE,
 pop_id INTEGER REFERENCES demo_pops(id) ON DELETE CASCADE,
 reference TEXT NOT NULL UNIQUE, description TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 0,
 unit TEXT, amount REAL NOT NULL CHECK(amount>=0),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','posted')),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS demo_transfer_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, demo_key TEXT NOT NULL UNIQUE,
 from_account_id INTEGER NOT NULL REFERENCES demo_finance_accounts(id) ON DELETE CASCADE,
 to_account_id INTEGER NOT NULL REFERENCES demo_finance_accounts(id) ON DELETE CASCADE,
 amount REAL NOT NULL CHECK(amount>0), reference TEXT NOT NULL UNIQUE,
 description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','posted')),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS demo_locations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE,
 category TEXT NOT NULL CHECK(category IN ('zone','sub-zone','box')),
 name TEXT NOT NULL, parent_id INTEGER REFERENCES demo_locations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_demo_pops_branch ON demo_pops(branch_id);
CREATE INDEX IF NOT EXISTS idx_demo_accounts_owner ON demo_finance_accounts(branch_id,pop_id);
CREATE INDEX IF NOT EXISTS idx_demo_ledger_account ON demo_finance_ledger_entries(account_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_demo_operations_scope ON demo_branch_pop_operations(branch_id,pop_id,category,status);
