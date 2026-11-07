-- Customer connected-device inventory and immutable change history.
-- Values are nullable until verified by a router/OLT source or entered by an authorized operator.
CREATE TABLE IF NOT EXISTS customer_connected_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  mac_address TEXT NOT NULL,
  ip_address TEXT,
  hostname TEXT,
  vendor TEXT,
  device_type TEXT NOT NULL DEFAULT 'other' CHECK (device_type IN ('onu_ont','router','wifi_router','switch','other')),
  ownership TEXT NOT NULL DEFAULT 'unknown' CHECK (ownership IN ('company','customer','unknown')),
  brand TEXT,
  model TEXT,
  serial_number TEXT,
  firmware_version TEXT,
  hardware_version TEXT,
  pppoe_username TEXT,
  router_id INTEGER,
  router_name TEXT,
  olt_device_id INTEGER,
  olt_name TEXT,
  pon_port_id INTEGER,
  pon_name TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('mikrotik_pppoe','mikrotik_dhcp','mikrotik_arp','olt_api','snmp','manual')),
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT,
  is_current INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(customer_id, mac_address)
);
CREATE INDEX IF NOT EXISTS idx_customer_connected_devices_customer
  ON customer_connected_devices(customer_id, is_current, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_connected_devices_mac
  ON customer_connected_devices(mac_address);
CREATE INDEX IF NOT EXISTS idx_customer_connected_devices_router
  ON customer_connected_devices(router_id, status);
CREATE TABLE IF NOT EXISTS customer_connected_device_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES customer_connected_devices(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('discovered','changed','went_online','went_offline','ownership_changed','retired')),
  old_mac_address TEXT,
  new_mac_address TEXT,
  snapshot_json TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'system',
  changed_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_device_history_customer
  ON customer_connected_device_history(customer_id, created_at DESC);
CREATE TRIGGER IF NOT EXISTS trg_customer_connected_device_insert_history
AFTER INSERT ON customer_connected_devices
BEGIN
  INSERT INTO customer_connected_device_history
    (device_id, customer_id, event_type, new_mac_address, snapshot_json, source)
  VALUES
    (NEW.id, NEW.customer_id, 'discovered', NEW.mac_address,
     json_object('mac_address',NEW.mac_address,'ip_address',NEW.ip_address,'hostname',NEW.hostname,
       'vendor',NEW.vendor,'device_type',NEW.device_type,'ownership',NEW.ownership,'brand',NEW.brand,
       'model',NEW.model,'serial_number',NEW.serial_number,'firmware_version',NEW.firmware_version,
       'hardware_version',NEW.hardware_version,'pppoe_username',NEW.pppoe_username,
       'router_id',NEW.router_id,'router_name',NEW.router_name,'olt_device_id',NEW.olt_device_id,
       'olt_name',NEW.olt_name,'pon_port_id',NEW.pon_port_id,'pon_name',NEW.pon_name,
       'source',NEW.source,'status',NEW.status), NEW.source);
END;
CREATE TRIGGER IF NOT EXISTS trg_customer_connected_device_update_history
AFTER UPDATE ON customer_connected_devices
WHEN OLD.mac_address IS NOT NEW.mac_address
  OR OLD.ip_address IS NOT NEW.ip_address
  OR OLD.hostname IS NOT NEW.hostname
  OR OLD.vendor IS NOT NEW.vendor
  OR OLD.device_type IS NOT NEW.device_type
  OR OLD.ownership IS NOT NEW.ownership
  OR OLD.brand IS NOT NEW.brand
  OR OLD.model IS NOT NEW.model
  OR OLD.serial_number IS NOT NEW.serial_number
  OR OLD.firmware_version IS NOT NEW.firmware_version
  OR OLD.hardware_version IS NOT NEW.hardware_version
  OR OLD.router_id IS NOT NEW.router_id
  OR OLD.olt_device_id IS NOT NEW.olt_device_id
  OR OLD.pon_port_id IS NOT NEW.pon_port_id
  OR OLD.status IS NOT NEW.status
  OR OLD.is_current IS NOT NEW.is_current
BEGIN
  INSERT INTO customer_connected_device_history
    (device_id, customer_id, event_type, old_mac_address, new_mac_address, snapshot_json, source)
  VALUES
    (NEW.id, NEW.customer_id,
     CASE WHEN OLD.ownership IS NOT NEW.ownership THEN 'ownership_changed'
          WHEN OLD.status IS NOT NEW.status AND NEW.status='online' THEN 'went_online'
          WHEN OLD.status IS NOT NEW.status AND NEW.status='offline' THEN 'went_offline'
          WHEN NEW.is_current=0 THEN 'retired' ELSE 'changed' END,
     OLD.mac_address, NEW.mac_address,
     json_object('mac_address',NEW.mac_address,'ip_address',NEW.ip_address,'hostname',NEW.hostname,
       'vendor',NEW.vendor,'device_type',NEW.device_type,'ownership',NEW.ownership,'brand',NEW.brand,
       'model',NEW.model,'serial_number',NEW.serial_number,'firmware_version',NEW.firmware_version,
       'hardware_version',NEW.hardware_version,'pppoe_username',NEW.pppoe_username,
       'router_id',NEW.router_id,'router_name',NEW.router_name,'olt_device_id',NEW.olt_device_id,
       'olt_name',NEW.olt_name,'pon_port_id',NEW.pon_port_id,'pon_name',NEW.pon_name,
       'source',NEW.source,'status',NEW.status), NEW.source);
END;

-- Separate idempotency ledger for subscriber device telemetry. The existing
-- network_ingest_events event_type CHECK remains unchanged for compatibility.
CREATE TABLE IF NOT EXISTS network_ingest_subscriber_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  mac_address TEXT NOT NULL,
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(router_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_ingest_subscriber_events_customer
  ON network_ingest_subscriber_events(customer_id, received_at DESC);
