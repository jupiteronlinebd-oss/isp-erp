-- Switch monitoring is isolated from Router/OLT schema and customer billing.
CREATE TABLE IF NOT EXISTS switch_snmp_ports_latest (
 device_id INTEGER NOT NULL REFERENCES network_devices(id),
 if_index INTEGER NOT NULL CHECK(if_index>0),
 if_name TEXT NOT NULL,
 if_alias TEXT,
 port_type TEXT NOT NULL DEFAULT 'GE',
 status TEXT NOT NULL CHECK(status IN ('up','down','unknown')),
 speed_bps INTEGER,
 rx_bytes INTEGER,
 tx_bytes INTEGER,
 rx_bps INTEGER,
 tx_bps INTEGER,
 source_timestamp TEXT NOT NULL,
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(device_id,if_index)
);
CREATE TABLE IF NOT EXISTS switch_snmp_traffic_samples (
 device_id INTEGER NOT NULL REFERENCES network_devices(id),
 if_index INTEGER NOT NULL,
 source_timestamp TEXT NOT NULL,
 rx_bytes INTEGER,
 tx_bytes INTEGER,
 rx_bps INTEGER,
 tx_bps INTEGER,
 PRIMARY KEY(device_id,if_index,source_timestamp)
);
CREATE INDEX IF NOT EXISTS idx_switch_traffic_retention ON switch_snmp_traffic_samples(source_timestamp);
CREATE INDEX IF NOT EXISTS idx_switch_traffic_device_time ON switch_snmp_traffic_samples(device_id,source_timestamp DESC);
