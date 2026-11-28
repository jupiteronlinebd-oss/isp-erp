-- Apply after 2026-11-28_hotspot_access.sql via the existing migration registry.
-- Preserve old single-device profiles as-is. D1 ALTER takes one column.
ALTER TABLE hotspot_package_policies ADD COLUMN max_hotspot_devices INTEGER NOT NULL DEFAULT 1
 CHECK(typeof(max_hotspot_devices)='integer' AND max_hotspot_devices BETWEEN 1 AND 32);

-- Coordinates describe infrastructure, never the customer's precise device GPS.
CREATE TABLE IF NOT EXISTS hotspot_zones(
 id INTEGER PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL,
 zone_name TEXT NOT NULL CHECK(length(trim(zone_name)) BETWEEN 1 AND 150),
 nas_port_or_interface TEXT NOT NULL CHECK(length(trim(nas_port_or_interface)) BETWEEN 1 AND 100),
 ap_mac_address TEXT,
 latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()),
 UNIQUE(tenant_id, router_id, nas_port_or_interface),
 UNIQUE(tenant_id, router_id, id),
 FOREIGN KEY(tenant_id,router_id) REFERENCES hotspot_router_policies(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS hotspot_session_locations(
 id INTEGER PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL,
 customer_id INTEGER NOT NULL,
 event_id TEXT NOT NULL CHECK(length(event_id) BETWEEN 1 AND 100),
 client_mac_digest TEXT NOT NULL CHECK(length(client_mac_digest)=64 AND client_mac_digest NOT GLOB '*[^0-9a-f]*'),
 zone_id INTEGER,
 location_source TEXT GENERATED ALWAYS AS (CASE WHEN zone_id IS NULL THEN 'UNKNOWN' ELSE 'AP_ZONE' END) VIRTUAL,
 logged_at INTEGER NOT NULL DEFAULT (unixepoch()),
 UNIQUE(tenant_id,router_id,event_id),
 FOREIGN KEY(tenant_id,router_id) REFERENCES hotspot_router_policies(tenant_id,router_id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES hotspot_customer_access(tenant_id,customer_id),
 FOREIGN KEY(tenant_id,router_id,zone_id) REFERENCES hotspot_zones(tenant_id,router_id,id)
);
CREATE INDEX IF NOT EXISTS idx_hotspot_locations_recent
 ON hotspot_session_locations(tenant_id,customer_id,logged_at);
CREATE INDEX IF NOT EXISTS idx_hotspot_locations_retention
 ON hotspot_session_locations(tenant_id,logged_at);
CREATE TABLE IF NOT EXISTS hotspot_abuse_alerts(
 id INTEGER PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 customer_id INTEGER NOT NULL,
 unique_mac_count_24h INTEGER NOT NULL CHECK(unique_mac_count_24h>0),
 unique_zone_count_24h INTEGER NOT NULL CHECK(unique_zone_count_24h>=0),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()),
 resolved_at INTEGER,
 CHECK(resolved_at IS NULL OR resolved_at>=created_at),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES hotspot_customer_access(tenant_id,customer_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hotspot_one_open_alert
 ON hotspot_abuse_alerts(tenant_id,customer_id) WHERE resolved_at IS NULL;
CREATE TABLE IF NOT EXISTS hotspot_observation_routers(
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 PRIMARY KEY(tenant_id,router_id),
 FOREIGN KEY(tenant_id,router_id) REFERENCES hotspot_router_policies(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS hotspot_observation_rate(
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL,
 minute INTEGER NOT NULL,
 used INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,router_id),
 FOREIGN KEY(tenant_id,router_id) REFERENCES hotspot_router_policies(tenant_id,router_id)
);
