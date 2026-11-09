-- Universal OLT connector foundation (additive only).
-- Supports SNMP v2c/v3 configuration metadata for multiple vendors.
-- No credentials are stored in plaintext. Polling is not enabled until a verified
-- vendor/model profile and a trusted telemetry transport are available.

CREATE TABLE IF NOT EXISTS olt_vendor_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  model_pattern TEXT NOT NULL DEFAULT '*',
  snmp_version_support TEXT NOT NULL DEFAULT 'v2c,v3',
  profile_status TEXT NOT NULL DEFAULT 'discovery_only'
    CHECK (profile_status IN ('discovery_only','verified','disabled')),
  sys_object_id_prefix TEXT,
  mib_reference TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(vendor_key, model_pattern)
);

INSERT OR IGNORE INTO olt_vendor_profiles(vendor_key,display_name,model_pattern,snmp_version_support,profile_status,notes) VALUES
 ('zte','ZTE','*','v2c,v3','discovery_only','Universal ZTE profile placeholder; populate verified model/MIB mappings before live polling.'),
 ('cdata','C-Data','*','v2c,v3','discovery_only','Model-specific MIB/OID verification required.'),
 ('syrotech','Syrotech','*','v2c,v3','discovery_only','Model-specific MIB/OID verification required.'),
 ('richerlink','RicherLink','*','v2c,v3','discovery_only','Model-specific MIB/OID verification required.'),
 ('bdcom','BDCOM','*','v2c,v3','discovery_only','Model-specific MIB/OID verification required.'),
 ('ecom','Ecom','*','v2c,v3','discovery_only','Model-specific MIB/OID verification required.');

CREATE TABLE IF NOT EXISTS olt_connector_configs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL UNIQUE REFERENCES network_devices(id) ON DELETE CASCADE,
  vendor_key TEXT NOT NULL,
  model TEXT,
  firmware_version TEXT,
  management_host TEXT NOT NULL,
  management_port INTEGER NOT NULL DEFAULT 161 CHECK(management_port BETWEEN 1 AND 65535),
  transport TEXT NOT NULL DEFAULT 'udp' CHECK(transport IN ('udp','tcp')),
  snmp_version TEXT NOT NULL CHECK(snmp_version IN ('v2c','v3')),
  security_name TEXT,
  security_level TEXT CHECK(security_level IS NULL OR security_level IN ('noAuthNoPriv','authNoPriv','authPriv')),
  auth_protocol TEXT,
  privacy_protocol TEXT,
  credential_ciphertext TEXT,
  profile_id INTEGER REFERENCES olt_vendor_profiles(id) ON DELETE SET NULL,
  polling_enabled INTEGER NOT NULL DEFAULT 0 CHECK(polling_enabled IN (0,1)),
  connection_status TEXT NOT NULL DEFAULT 'not_configured'
    CHECK(connection_status IN ('not_configured','pending','online','offline','unsupported','error')),
  last_success_at TEXT,
  last_attempt_at TEXT,
  last_error_code TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_olt_connector_vendor ON olt_connector_configs(vendor_key,model);
CREATE INDEX IF NOT EXISTS idx_olt_connector_status ON olt_connector_configs(connection_status,polling_enabled);

CREATE TABLE IF NOT EXISTS olt_connector_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  sample_type TEXT NOT NULL CHECK(sample_type IN ('system','pon','onu','alarm','interface')),
  item_key TEXT NOT NULL,
  status TEXT,
  rx_power_dbm REAL,
  tx_power_dbm REAL,
  rx_bps INTEGER,
  tx_bps INTEGER,
  online_count INTEGER,
  offline_count INTEGER,
  total_count INTEGER,
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_olt_samples_device_time ON olt_connector_samples(device_id,source_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_olt_samples_type_item ON olt_connector_samples(device_id,sample_type,item_key,source_timestamp DESC);
