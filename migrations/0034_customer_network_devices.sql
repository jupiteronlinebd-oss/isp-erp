-- Customer device inventory with ownership and provenance separated from live telemetry.
CREATE TABLE IF NOT EXISTS customer_network_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  device_type TEXT NOT NULL CHECK (device_type IN ('router','onu_ont','wifi_router','switch','access_point','other')),
  ownership TEXT NOT NULL DEFAULT 'customer_owned' CHECK (ownership IN ('company_owned','customer_owned','leased')),
  mac_address TEXT,
  ip_address TEXT,
  hostname TEXT,
  brand TEXT,
  model TEXT,
  serial_number TEXT,
  firmware_version TEXT,
  pppoe_username TEXT,
  router_id INTEGER REFERENCES erp_mikrotik_routers(id) ON DELETE SET NULL,
  olt_name TEXT,
  pon_port TEXT,
  connection_source TEXT NOT NULL DEFAULT 'manual' CHECK (connection_source IN ('manual','mikrotik','olt','radius','dhcp')),
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown','retired')),
  last_seen_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_network_devices_customer ON customer_network_devices(customer_id,status);
CREATE INDEX IF NOT EXISTS idx_customer_network_devices_mac ON customer_network_devices(mac_address);
CREATE INDEX IF NOT EXISTS idx_customer_network_devices_ip ON customer_network_devices(ip_address);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_network_devices_active_mac_unique ON customer_network_devices(lower(mac_address)) WHERE mac_address IS NOT NULL AND status!='retired';\n