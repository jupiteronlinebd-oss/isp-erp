-- Branch-aware network device inventory. Existing devices remain unassigned until an admin maps them.
ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL;
ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id INTEGER REFERENCES pops(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_mikrotik_router_branch ON erp_mikrotik_routers(branch_id,pop_id,is_active);

CREATE TABLE IF NOT EXISTS network_devices (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 device_type TEXT NOT NULL CHECK(device_type IN ('olt','switch')),
 name TEXT NOT NULL,
 vendor TEXT,
 model TEXT,
 management_host TEXT,
 management_port INTEGER,
 branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
 pop_id INTEGER REFERENCES pops(id) ON DELETE SET NULL,
 serial_number TEXT,
 notes TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive','maintenance')),
 created_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 CHECK(pop_id IS NULL OR pop_id > 0)
);
CREATE INDEX IF NOT EXISTS idx_network_devices_branch_type ON network_devices(branch_id,device_type,status);
