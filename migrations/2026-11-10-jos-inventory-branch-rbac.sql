-- JOS Inventory branch and permission foundation. Additive migration only.
-- Role names are illustrative; authorization must be enforced by server-side API.
CREATE TABLE IF NOT EXISTS jos_inventory_branches (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 code TEXT NOT NULL UNIQUE,
 parent_id INTEGER REFERENCES jos_inventory_branches(id),
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS jos_inventory_role_permissions (
 role_key TEXT NOT NULL,
 permission_key TEXT NOT NULL,
 allowed INTEGER NOT NULL DEFAULT 0 CHECK(allowed IN (0,1)),
 PRIMARY KEY(role_key,permission_key)
);
CREATE TABLE IF NOT EXISTS jos_inventory_staff_branches (
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
 PRIMARY KEY(staff_id,branch_id)
);
CREATE TABLE IF NOT EXISTS jos_inventory_branch_stock (
 branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
 inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
 quantity REAL NOT NULL DEFAULT 0 CHECK(quantity >= 0),
 reserved_quantity REAL NOT NULL DEFAULT 0 CHECK(reserved_quantity >= 0),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(branch_id,inventory_item_id),
 CHECK(reserved_quantity <= quantity)
);
CREATE TABLE IF NOT EXISTS jos_inventory_transfers (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 from_branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
 to_branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
 status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','approved','dispatched','received','rejected','cancelled')),
 requested_by INTEGER NOT NULL REFERENCES staff(id),
 approved_by INTEGER REFERENCES staff(id),
 received_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 approved_at TEXT,
 received_at TEXT,
 CHECK(from_branch_id <> to_branch_id)
);
CREATE TABLE IF NOT EXISTS jos_inventory_transfer_lines (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 transfer_id INTEGER NOT NULL REFERENCES jos_inventory_transfers(id),
 inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
 serial_unit_id INTEGER REFERENCES jos_inventory_serial_units(id),
 quantity REAL NOT NULL CHECK(quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_jos_transfers_branch_status ON jos_inventory_transfers(from_branch_id,to_branch_id,status);
CREATE TABLE IF NOT EXISTS jos_inventory_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 actor_staff_id INTEGER REFERENCES staff(id),
 branch_id INTEGER REFERENCES jos_inventory_branches(id),
 action TEXT NOT NULL,
 entity_type TEXT NOT NULL,
 entity_id TEXT NOT NULL,
 details_json TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_jos_audit_branch_time ON jos_inventory_audit(branch_id,created_at);
