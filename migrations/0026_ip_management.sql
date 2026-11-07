-- IP address plan, subnet and allocation registry. Manual records do not imply live sync.
CREATE TABLE IF NOT EXISTS ip_networks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, network_cidr TEXT NOT NULL UNIQUE,
 ip_version INTEGER NOT NULL DEFAULT 4 CHECK (ip_version IN (4,6)),
 network_type TEXT NOT NULL DEFAULT 'private' CHECK (network_type IN ('private','public','pppoe','static','dhcp','management','transit')),
 gateway_ip TEXT, dns_servers TEXT, vlan_id INTEGER CHECK (vlan_id IS NULL OR (vlan_id BETWEEN 1 AND 4094)),
 pool_start TEXT, pool_end TEXT, router_id INTEGER REFERENCES erp_mikrotik_routers(id) ON DELETE SET NULL,
 zone_name TEXT, sub_zone_name TEXT, box_name TEXT, description TEXT,
 status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','inactive')),
 source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','mikrotik_sync')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ip_networks_status_type ON ip_networks(status, network_type);
CREATE INDEX IF NOT EXISTS idx_ip_networks_router ON ip_networks(router_id);
CREATE TABLE IF NOT EXISTS ip_address_allocations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, network_id INTEGER NOT NULL REFERENCES ip_networks(id) ON DELETE CASCADE,
 ip_address TEXT NOT NULL, customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
 allocation_type TEXT NOT NULL DEFAULT 'reserved' CHECK (allocation_type IN ('gateway','reserved','static','dhcp_lease','pppoe','management')),
 label TEXT, status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','allocated','released')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(network_id, ip_address)
);
CREATE INDEX IF NOT EXISTS idx_ip_allocations_customer ON ip_address_allocations(customer_id);
