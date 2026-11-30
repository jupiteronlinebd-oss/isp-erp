CREATE TABLE IF NOT EXISTS network_workspace_vendors(
 vendor_key TEXT PRIMARY KEY,label TEXT NOT NULL,family TEXT NOT NULL,modes_json TEXT NOT NULL CHECK(json_valid(modes_json))
);
INSERT OR IGNORE INTO network_workspace_vendors VALUES
 ('mikrotik','MikroTik RouterOS','mikrotik','["api","api_ssl","direct_rest","outbound_agent","snmp","tunnel_rest"]'),
 ('huawei','Huawei switch / router','switch','["ssh","netconf","restconf","snmp2","snmp3","tunnel"]'),
 ('cisco','Cisco IOS / ASR','switch','["ssh","netconf","restconf","snmp2","snmp3","tunnel"]'),
 ('juniper','Juniper Junos','switch','["ssh","netconf","restconf","snmp2","snmp3","tunnel"]'),
 ('ecom_olt','Ecom OLT','olt','["snmp2","snmp3","ssh","telnet","olt_web"]'),
 ('vsol_olt','V-SOL OLT','olt','["snmp2","snmp3","ssh","telnet","olt_web"]'),
 ('bdcom_olt','BDCOM OLT','olt','["snmp2","snmp3","ssh","telnet","olt_web"]'),
 ('cdata_olt','C-Data OLT','olt','["snmp2","snmp3","ssh","telnet","olt_web"]'),
 ('huawei_olt','Huawei OLT','olt','["snmp2","snmp3","ssh","telnet","olt_web"]'),
 ('linux','Linux / Ubuntu RADIUS & collector','collector','["heartbeat","radius","ssh_tunnel"]');
CREATE TABLE IF NOT EXISTS network_workspace_devices(
 tenant_id TEXT NOT NULL,device_id INTEGER NOT NULL UNIQUE REFERENCES network_devices(id),vendor_key TEXT NOT NULL REFERENCES network_workspace_vendors(vendor_key),
 role TEXT NOT NULL,config_json TEXT NOT NULL CHECK(json_valid(config_json)),revision INTEGER NOT NULL,last_operation TEXT NOT NULL,
 PRIMARY KEY(tenant_id,device_id),UNIQUE(tenant_id,last_operation)
);
CREATE TABLE IF NOT EXISTS network_workspace_visibility(
 tenant_id TEXT NOT NULL,role TEXT NOT NULL,disabled_json TEXT NOT NULL CHECK(json_valid(disabled_json)),revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,role)
);
CREATE TABLE IF NOT EXISTS network_workspace_jobs(
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,device_id INTEGER NOT NULL REFERENCES network_devices(id),
 request_id TEXT NOT NULL,operation TEXT NOT NULL,subject_id INTEGER,staff_id INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','running','completed','failed','cancelled')),
 attempt INTEGER NOT NULL DEFAULT 0,issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 lease TEXT,lease_until INTEGER,transport TEXT,last_error TEXT,finished_at TEXT,
 UNIQUE(tenant_id,device_id,request_id)
);
CREATE INDEX IF NOT EXISTS network_workspace_job_status ON network_workspace_jobs(tenant_id,device_id,status,id);
CREATE TABLE IF NOT EXISTS network_workspace_collector_state(
 tenant_id TEXT NOT NULL,device_id INTEGER NOT NULL,agent_id INTEGER NOT NULL,seen_at INTEGER NOT NULL,
 capabilities TEXT NOT NULL CHECK(json_valid(capabilities)),PRIMARY KEY(tenant_id,device_id,agent_id)
);
