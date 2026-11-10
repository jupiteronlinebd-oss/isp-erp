-- JOS Inventory phase 2: POS and supplier foundation. Additive only; no production migration executed.
CREATE TABLE IF NOT EXISTS jos_inventory_vendors (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 phone TEXT,
 email TEXT,
 address TEXT,
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS jos_inventory_buyers (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 phone TEXT,
 buyer_type TEXT NOT NULL DEFAULT 'retail' CHECK(buyer_type IN ('retail','wholesale')),
 credit_limit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_limit_minor >= 0),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS jos_inventory_sales (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 invoice_number TEXT NOT NULL UNIQUE,
 buyer_id INTEGER REFERENCES jos_inventory_buyers(id),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','issued','partially_paid','paid','void')),
 currency TEXT NOT NULL DEFAULT 'BDT' CHECK(currency='BDT'),
 subtotal_minor INTEGER NOT NULL DEFAULT 0 CHECK(subtotal_minor >= 0),
 discount_minor INTEGER NOT NULL DEFAULT 0 CHECK(discount_minor >= 0),
 total_minor INTEGER NOT NULL DEFAULT 0 CHECK(total_minor >= 0),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 issued_at TEXT,
 CHECK(discount_minor <= subtotal_minor),
 CHECK(total_minor = subtotal_minor - discount_minor)
);
CREATE TABLE IF NOT EXISTS jos_inventory_sale_lines (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 sale_id INTEGER NOT NULL REFERENCES jos_inventory_sales(id),
 inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
 serial_unit_id INTEGER REFERENCES jos_inventory_serial_units(id),
 quantity REAL NOT NULL CHECK(quantity > 0),
 unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor >= 0),
 line_total_minor INTEGER NOT NULL CHECK(line_total_minor >= 0)
);
CREATE INDEX IF NOT EXISTS idx_jos_sale_lines_sale ON jos_inventory_sale_lines(sale_id);
CREATE TABLE IF NOT EXISTS jos_inventory_sale_payments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 sale_id INTEGER NOT NULL REFERENCES jos_inventory_sales(id),
 amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
 method TEXT NOT NULL CHECK(method IN ('cash','bank','bkash','nagad','sslcommerz','other')),
 external_transaction_id TEXT UNIQUE,
 idempotency_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','rejected','refunded')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 verified_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jos_payments_sale_status ON jos_inventory_sale_payments(sale_id,status);
CREATE TABLE IF NOT EXISTS jos_inventory_rma (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 serial_unit_id INTEGER NOT NULL REFERENCES jos_inventory_serial_units(id),
 vendor_id INTEGER REFERENCES jos_inventory_vendors(id),
 sale_id INTEGER REFERENCES jos_inventory_sales(id),
 client_id INTEGER REFERENCES customers(id),
 status TEXT NOT NULL DEFAULT 'opened' CHECK(status IN ('opened','sent_to_vendor','received','repaired','replaced','rejected','closed')),
 reason TEXT NOT NULL,
 opened_at TEXT NOT NULL DEFAULT (datetime('now')),
 closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jos_rma_status ON jos_inventory_rma(status,opened_at);
