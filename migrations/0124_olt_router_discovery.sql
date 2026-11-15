-- Router-origin OLT discovery is observational and read-only. No network/device
-- assignments, router configurations, or optical polling are changed.
CREATE TABLE IF NOT EXISTS olt_router_discovery_runs (
 router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
 last_received_at TEXT NOT NULL DEFAULT (datetime('now')),
 last_neighbor_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS olt_router_observations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
 neighbor_key TEXT NOT NULL,
 device_id INTEGER REFERENCES network_devices(id) ON DELETE SET NULL,
 management_ip TEXT,
 mac_address TEXT,
 advertised_identity TEXT,
 advertised_platform TEXT,
 local_interface TEXT,
 match_basis TEXT NOT NULL CHECK(match_basis IN ('management_ip','candidate','ambiguous_ip')),
 first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
 last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
 seen_count INTEGER NOT NULL DEFAULT 1,
 UNIQUE(router_id,neighbor_key)
);
CREATE INDEX IF NOT EXISTS idx_olt_router_observations_device_seen ON olt_router_observations(device_id,last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_olt_router_observations_router_seen ON olt_router_observations(router_id,last_seen_at DESC);
