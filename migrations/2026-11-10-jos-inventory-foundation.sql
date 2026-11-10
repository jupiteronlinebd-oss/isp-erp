-- JOS Inventory phase 1: additive schema only. Existing inventory_items and inventory_transactions remain untouched.
-- Apply through reviewed migration workflow; do not run schema.sql against production as a substitute.
CREATE TABLE IF NOT EXISTS jos_inventory_categories (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 parent_id INTEGER REFERENCES jos_inventory_categories(id),
 name TEXT NOT NULL,
 slug TEXT NOT NULL UNIQUE,
 name_bn TEXT,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_jos_categories_parent ON jos_inventory_categories(parent_id);

CREATE TABLE IF NOT EXISTS jos_inventory_serial_units (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
 serial_number TEXT NOT NULL UNIQUE,
 mac_address TEXT UNIQUE,
 status TEXT NOT NULL DEFAULT 'in_stock' CHECK(status IN ('in_stock','reserved','assigned','sold','faulty','rma','retired')),
 client_id INTEGER REFERENCES customers(id),
 branch_id INTEGER,
 warranty_expires_at TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 CHECK(status <> 'assigned' OR client_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_jos_serial_item_status ON jos_inventory_serial_units(inventory_item_id,status);
CREATE INDEX IF NOT EXISTS idx_jos_serial_client ON jos_inventory_serial_units(client_id);

CREATE TABLE IF NOT EXISTS jos_inventory_stock_ledger (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
 serial_unit_id INTEGER REFERENCES jos_inventory_serial_units(id),
 movement_type TEXT NOT NULL CHECK(movement_type IN ('purchase','sale','assignment','return','transfer_in','transfer_out','adjustment','reversal','wastage')),
 quantity_delta REAL NOT NULL CHECK(quantity_delta <> 0),
 unit_cost_minor INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_minor >= 0),
 branch_id INTEGER,
 reference_type TEXT NOT NULL,
 reference_id TEXT NOT NULL,
 idempotency_key TEXT NOT NULL UNIQUE,
 reversal_of INTEGER UNIQUE REFERENCES jos_inventory_stock_ledger(id),
 actor_id INTEGER,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_jos_stock_item_time ON jos_inventory_stock_ledger(inventory_item_id,created_at);
CREATE INDEX IF NOT EXISTS idx_jos_stock_reference ON jos_inventory_stock_ledger(reference_type,reference_id);
