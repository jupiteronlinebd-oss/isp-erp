-- Standalone overlays. Legacy router, optical discovery and customer tables stay authoritative.
CREATE TABLE IF NOT EXISTS network_olt_switches (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, device_category TEXT NOT NULL CHECK(device_category IN ('SWITCH','ROUTER','OLT')),
 branch_id INTEGER, pop_id INTEGER, host TEXT NOT NULL, snmp_port INTEGER CHECK(snmp_port BETWEEN 1 AND 65535),
 snmp_version TEXT NOT NULL CHECK(snmp_version IN ('2c','3')), polling_interval_sec INTEGER CHECK(polling_interval_sec > 0),
 snmp_ro_enabled INTEGER NOT NULL DEFAULT 0 CHECK(snmp_ro_enabled IN (0,1)), snmp_ro_community_enc TEXT,
 snmp_rw_enabled INTEGER NOT NULL DEFAULT 0 CHECK(snmp_rw_enabled IN (0,1)), snmp_rw_community_enc TEXT,
 oid_profile TEXT NOT NULL CHECK(json_valid(oid_profile)), high_temp_c REAL, rx_warning_dbm REAL, rx_critical_dbm REAL,
 collector_hash TEXT, revision INTEGER NOT NULL DEFAULT 1, archived_at TEXT, last_sample INTEGER, oper_status TEXT,
 uptime_text TEXT, cpu_usage_pct REAL, ram_usage_pct REAL, temperature_c REAL, PRIMARY KEY(tenant_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS olt_switch_host ON network_olt_switches(tenant_id,host COLLATE NOCASE,snmp_port) WHERE archived_at IS NULL;
CREATE TABLE IF NOT EXISTS network_olt_ports (
 tenant_id TEXT NOT NULL, device_id TEXT NOT NULL, port_key TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('pon','interface','uplink')),
 name TEXT, description TEXT, admin_status TEXT, oper_status TEXT, rx_power_dbm REAL, tx_power_dbm REAL,
 last_sample INTEGER NOT NULL, PRIMARY KEY(tenant_id,device_id,port_key),
 FOREIGN KEY(tenant_id,device_id) REFERENCES network_olt_switches(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS network_olt_onus (
 tenant_id TEXT NOT NULL, device_id TEXT NOT NULL, onu_key TEXT NOT NULL, pon_key TEXT, serial TEXT, mac_address TEXT, pppoe_username TEXT,
 description TEXT, admin_status TEXT, oper_status TEXT, rx_power_dbm REAL, tx_power_dbm REAL, last_sample INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,device_id,onu_key), FOREIGN KEY(tenant_id,device_id) REFERENCES network_olt_switches(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS network_olt_operations (
 tenant_id TEXT NOT NULL,device_id TEXT NOT NULL,id TEXT NOT NULL,actor_id INTEGER NOT NULL,revision INTEGER NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN ('probe','description','admin')),target_kind TEXT,target_key TEXT,desired TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','verified','failed','cancelled')),
 requested_at INTEGER NOT NULL,lease TEXT,lease_until INTEGER,result_text TEXT,PRIMARY KEY(tenant_id,device_id,id),
 FOREIGN KEY(tenant_id,device_id) REFERENCES network_olt_switches(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS olt_operations_pending ON network_olt_operations(tenant_id,device_id,status,requested_at);
