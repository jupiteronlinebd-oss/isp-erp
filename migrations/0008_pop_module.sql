CREATE TABLE IF NOT EXISTS pops (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 pop_code TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL,
 address TEXT,
 zone_id INTEGER,
 sub_zone_id INTEGER,
 box_id INTEGER,
 contact_person TEXT,
 phone TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive','maintenance')),
 notes TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pops_status ON pops(status);
CREATE INDEX IF NOT EXISTS idx_pops_zone ON pops(zone_id,sub_zone_id,box_id);
CREATE TABLE IF NOT EXISTS pop_tariffs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 pop_id INTEGER NOT NULL,
 name TEXT NOT NULL,
 monthly_charge REAL NOT NULL DEFAULT 0 CHECK(monthly_charge>=0),
 effective_from TEXT,
 effective_to TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 notes TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pop_tariffs_pop ON pop_tariffs(pop_id,status);
CREATE TABLE IF NOT EXISTS pop_funding (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 pop_id INTEGER NOT NULL,
 entry_type TEXT NOT NULL CHECK(entry_type IN ('funding','expense')),
 amount REAL NOT NULL CHECK(amount>0),
 reference TEXT,
 description TEXT NOT NULL,
 entry_date TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pop_funding_pop_date ON pop_funding(pop_id,entry_date DESC);
CREATE TABLE IF NOT EXISTS client_pgw_payments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 pop_id INTEGER NOT NULL,
 customer_id INTEGER,
 invoice_id INTEGER,
 gateway TEXT NOT NULL,
 transaction_ref TEXT NOT NULL,
 amount REAL NOT NULL CHECK(amount>0),
 payment_date TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','rejected')),
 notes TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(gateway,transaction_ref)
);
CREATE INDEX IF NOT EXISTS idx_client_pgw_pop ON client_pgw_payments(pop_id,status,payment_date DESC);
CREATE TABLE IF NOT EXISTS pgw_settlements (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 pop_id INTEGER NOT NULL,
 gateway TEXT NOT NULL,
 settlement_ref TEXT NOT NULL UNIQUE,
 gross_amount REAL NOT NULL CHECK(gross_amount>=0),
 fee_amount REAL NOT NULL DEFAULT 0 CHECK(fee_amount>=0),
 net_amount REAL NOT NULL CHECK(net_amount>=0),
 settlement_date TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','reconciled','disputed')),
 notes TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pgw_settlement_pop_date ON pgw_settlements(pop_id,settlement_date DESC);
CREATE TABLE IF NOT EXISTS pop_notices (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 pop_id INTEGER NOT NULL,
 title TEXT NOT NULL,
 message TEXT NOT NULL,
 starts_at TEXT,
 ends_at TEXT,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pop_notices_pop_status ON pop_notices(pop_id,status);
