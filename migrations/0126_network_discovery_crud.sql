-- Additive inventory and authenticated discovery. Existing OLT/router records are untouched.
CREATE TABLE IF NOT EXISTS network_discovery_candidates (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 neighbor_key TEXT NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('lldp_mndp','arp')),
 device_type_hint TEXT NOT NULL DEFAULT 'unknown' CHECK(device_type_hint IN ('olt','switch','unknown')),
 identity TEXT,
 platform TEXT,
 management_ip TEXT,
 mac_address TEXT,
 local_interface TEXT,
 oui TEXT,
 device_id INTEGER REFERENCES network_devices(id) ON DELETE SET NULL,
 evidence TEXT NOT NULL DEFAULT 'unverified',
 last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
 first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
 seen_count INTEGER NOT NULL DEFAULT 1,
 ignored_at TEXT,
 ignored_by INTEGER,
 UNIQUE(router_id,neighbor_key)
);
CREATE INDEX IF NOT EXISTS idx_network_discovery_router ON network_discovery_candidates(router_id,last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_discovery_device ON network_discovery_candidates(device_id);
CREATE TABLE IF NOT EXISTS network_device_router_links (
 device_id INTEGER NOT NULL REFERENCES network_devices(id),
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 linked_at TEXT NOT NULL DEFAULT (datetime('now')),
 linked_by INTEGER,
 removed_at TEXT,
 removed_by INTEGER,
 PRIMARY KEY(device_id,router_id)
);
CREATE INDEX IF NOT EXISTS idx_network_device_router_links_router ON network_device_router_links(router_id,removed_at);
CREATE TABLE IF NOT EXISTS network_device_snmp_credentials (
 device_id INTEGER PRIMARY KEY REFERENCES network_devices(id),
 ciphertext TEXT NOT NULL,
 nonce TEXT NOT NULL,
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_by INTEGER
);
CREATE TABLE IF NOT EXISTS network_device_activity_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 device_id INTEGER,
 router_id INTEGER,
 candidate_id INTEGER,
 actor_staff_id INTEGER,
 action TEXT NOT NULL,
 detail TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_network_device_activity_audit ON network_device_activity_audit(device_id,created_at DESC);
CREATE TABLE IF NOT EXISTS network_discovery_receipts (
 router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),
 last_received_at TEXT NOT NULL DEFAULT (datetime('now')),
 last_record_count INTEGER NOT NULL DEFAULT 0
);
