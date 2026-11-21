-- Additive schema for the NMS routes and workers already present on main.
-- This migration creates no device inventory, does not enable polling, and
-- does not alter customer, billing, router, or existing telemetry rows.

CREATE TABLE IF NOT EXISTS nms_device_settings (
  device_id INTEGER PRIMARY KEY REFERENCES network_devices(id) ON DELETE CASCADE,
  connection_mode TEXT NOT NULL DEFAULT 'outbound_agent'
    CHECK (connection_mode IN ('outbound_agent','direct_snmp','wireguard_snmp')),
  snmp_version TEXT NOT NULL DEFAULT 'v2c' CHECK (snmp_version IN ('v2c','v3')),
  snmp_port INTEGER NOT NULL DEFAULT 161 CHECK (snmp_port BETWEEN 1 AND 65535),
  snmp_credential_ref TEXT,
  snmp_credential_ciphertext TEXT,
  polling_enabled INTEGER NOT NULL DEFAULT 1 CHECK (polling_enabled IN (0,1)),
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  pop_id INTEGER REFERENCES pops(id) ON DELETE SET NULL,
  updated_by_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (snmp_credential_ref IS NULL OR length(snmp_credential_ref) <= 500)
);

CREATE TABLE IF NOT EXISTS nms_agent_registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL DEFAULT 'jos-erp-telemetry-heartbeat',
  token_hash TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  last_seen_at TEXT,
  last_error TEXT,
  created_by_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  rotated_at TEXT,
  UNIQUE(router_device_id, agent_name)
);

CREATE TABLE IF NOT EXISTS nms_agent_device_map (
  agent_id INTEGER NOT NULL REFERENCES nms_agent_registrations(id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, device_id)
);

CREATE TABLE IF NOT EXISTS nms_ingest_events (
  event_id TEXT PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES nms_agent_registrations(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('heartbeat','inventory','metric','onu_snapshot','pppoe_snapshot','alert')),
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  payload_hash TEXT NOT NULL,
  rejected_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_nms_ingest_events_agent_time
  ON nms_ingest_events(agent_id, received_at DESC);

CREATE TABLE IF NOT EXISTS nms_metric_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('device','interface','vlan','pon','onu')),
  entity_key TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  metric_value REAL,
  metric_text TEXT,
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  agent_id INTEGER REFERENCES nms_agent_registrations(id) ON DELETE SET NULL,
  UNIQUE(device_id, entity_kind, entity_key, metric_key, source_timestamp)
);
CREATE INDEX IF NOT EXISTS idx_nms_metric_lookup
  ON nms_metric_samples(device_id, entity_kind, entity_key, metric_key, source_timestamp DESC);

CREATE TABLE IF NOT EXISTS nms_metric_hourly (
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  bucket_at TEXT NOT NULL,
  avg_value REAL,
  min_value REAL,
  max_value REAL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(device_id, entity_kind, entity_key, metric_key, bucket_at)
);

CREATE TABLE IF NOT EXISTS nms_metric_daily (
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  bucket_date TEXT NOT NULL,
  avg_value REAL,
  min_value REAL,
  max_value REAL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(device_id, entity_kind, entity_key, metric_key, bucket_date)
);

CREATE TABLE IF NOT EXISTS nms_discovered_interfaces (
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  if_index INTEGER NOT NULL,
  if_name TEXT NOT NULL,
  if_descr TEXT,
  if_type INTEGER,
  oper_status INTEGER,
  last_in_octets REAL,
  last_out_octets REAL,
  last_sample_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(device_id, if_index)
);
CREATE INDEX IF NOT EXISTS idx_nms_discovered_interfaces_name
  ON nms_discovered_interfaces(device_id, if_name);

CREATE TABLE IF NOT EXISTS nms_olt_onus (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  olt_device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  pon_port_key TEXT NOT NULL,
  onu_key TEXT NOT NULL,
  serial_number TEXT,
  learned_mac TEXT,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','los','unknown')),
  rx_power_dbm REAL,
  tx_power_dbm REAL,
  last_seen_at TEXT,
  client_code TEXT,
  user_name TEXT,
  client_name TEXT,
  client_mac_address TEXT,
  ip_address TEXT,
  olt_port TEXT,
  last_deregister_time TEXT,
  distance_m REAL,
  last_deregister_reason TEXT,
  description TEXT,
  olt_label TEXT,
  UNIQUE(olt_device_id, pon_port_key, onu_key)
);
CREATE INDEX IF NOT EXISTS idx_nms_onu_mac ON nms_olt_onus(learned_mac);

CREATE TABLE IF NOT EXISTS nms_olt_onu_previous_snapshots (
  onu_id INTEGER PRIMARY KEY REFERENCES nms_olt_onus(id) ON DELETE CASCADE,
  snapshot_at TEXT NOT NULL,
  snapshot_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nms_onu_pppoe_mappings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  onu_id INTEGER NOT NULL REFERENCES nms_olt_onus(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  pppoe_username TEXT,
  caller_id_mac TEXT,
  confidence TEXT NOT NULL DEFAULT 'auto_mac'
    CHECK (confidence IN ('auto_mac','manual','unlinked')),
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_confirmed_at TEXT,
  UNIQUE(onu_id)
);

CREATE TABLE IF NOT EXISTS nms_splitters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  pop_id INTEGER REFERENCES pops(id) ON DELETE SET NULL,
  parent_olt_device_id INTEGER REFERENCES network_devices(id) ON DELETE SET NULL,
  parent_pon_key TEXT,
  parent_splitter_id INTEGER REFERENCES nms_splitters(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  split_ratio TEXT NOT NULL CHECK (split_ratio IN ('1:2','1:4','1:8','1:16','1:32')),
  fiber_length_m REAL NOT NULL DEFAULT 0 CHECK (fiber_length_m >= 0),
  fusion_splice_count INTEGER NOT NULL DEFAULT 0 CHECK (fusion_splice_count >= 0),
  latitude REAL,
  longitude REAL,
  created_by_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (parent_splitter_id IS NOT NULL OR (parent_olt_device_id IS NOT NULL AND parent_pon_key IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_nms_splitter_parent
  ON nms_splitters(parent_splitter_id, parent_olt_device_id, parent_pon_key);

CREATE TABLE IF NOT EXISTS nms_onu_paths (
  onu_id INTEGER PRIMARY KEY REFERENCES nms_olt_onus(id) ON DELETE CASCADE,
  leaf_splitter_id INTEGER REFERENCES nms_splitters(id) ON DELETE SET NULL,
  drop_fiber_length_m REAL NOT NULL DEFAULT 0 CHECK (drop_fiber_length_m >= 0),
  drop_splice_count INTEGER NOT NULL DEFAULT 0 CHECK (drop_splice_count >= 0),
  expected_rx_dbm REAL,
  calculated_at TEXT
);

CREATE TABLE IF NOT EXISTS nms_alert_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,
  pop_id INTEGER REFERENCES pops(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('device_down','high_temperature','onu_power','group_power_drop')),
  threshold REAL,
  webhook_url TEXT,
  webhook_kind TEXT CHECK (webhook_kind IN ('telegram','whatsapp','generic')),
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0,1)),
  created_by_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS nms_alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER REFERENCES nms_alert_rules(id) ON DELETE SET NULL,
  device_id INTEGER REFERENCES network_devices(id) ON DELETE SET NULL,
  onu_id INTEGER REFERENCES nms_olt_onus(id) ON DELETE SET NULL,
  splitter_id INTEGER REFERENCES nms_splitters(id) ON DELETE SET NULL,
  entity_kind TEXT,
  entity_key TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('warning','critical')),
  message TEXT NOT NULL,
  detected_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending','sent','failed','disabled'))
);
CREATE INDEX IF NOT EXISTS idx_nms_alert_entity_open
  ON nms_alert_events(device_id, entity_kind, entity_key, resolved_at);

CREATE TABLE IF NOT EXISTS nms_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO permissions(permission_key, module, action, description) VALUES
 ('network.nms.view','network_nms','view','View permission-scoped NMS inventory, topology, metrics and alerts'),
 ('network.nms.discovery','network_nms','discovery','Run or accept read-only NMS discovery'),
 ('network.nms.devices.manage','network_nms','devices_manage','Manage NMS device connection modes and agent assignments'),
 ('network.nms.topology.manage','network_nms','topology_manage','Manage FTTH splitter and ONU path topology'),
 ('network.nms.graphs.view','network_nms','graphs_view','View NMS lifetime metric graphs'),
 ('network.nms.snmp.manage','network_nms','snmp_manage','Manage read-only SNMP connection metadata'),
 ('network.nms.alerts.manage','network_nms','alerts_manage','Manage NMS alert rules and webhook destinations'),
 ('network.nms.audit.view','network_nms','audit_view','View NMS audit history');

INSERT OR IGNORE INTO role_permissions(role_id, permission_id, allowed)
SELECT r.id, p.id, 1 FROM roles r JOIN permissions p
WHERE r.role_key IN ('admin','super_admin','network_engineer')
  AND p.permission_key IN ('network.nms.view','network.nms.discovery','network.nms.devices.manage','network.nms.topology.manage','network.nms.graphs.view','network.nms.snmp.manage','network.nms.alerts.manage','network.nms.audit.view');

INSERT OR IGNORE INTO role_permissions(role_id, permission_id, allowed)
SELECT r.id, p.id, 1 FROM roles r JOIN permissions p
WHERE r.role_key IN ('manager','support_staff')
  AND p.permission_key IN ('network.nms.view','network.nms.graphs.view');

