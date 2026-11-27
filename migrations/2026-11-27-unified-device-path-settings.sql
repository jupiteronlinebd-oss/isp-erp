-- Additive review-only foundation. Never activate or replace the existing router
-- modes, billing, collector tokens, or schedulers. Run only on a reviewed DB copy.
CREATE TABLE IF NOT EXISTS nms_connection_tenant (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 tenant_id TEXT NOT NULL UNIQUE CHECK(length(tenant_id) BETWEEN 1 AND 128)
);
CREATE TRIGGER IF NOT EXISTS nms_connection_tenant_immutable_update
 BEFORE UPDATE ON nms_connection_tenant BEGIN SELECT RAISE(ABORT,'Immutable installation identity'); END;
CREATE TRIGGER IF NOT EXISTS nms_connection_tenant_immutable_delete
 BEFORE DELETE ON nms_connection_tenant BEGIN SELECT RAISE(ABORT,'Immutable installation identity'); END;

-- Map to existing authenticated NMS agent records; no second bearer token store.
CREATE TABLE IF NOT EXISTS collector_nodes (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES nms_connection_tenant(tenant_id),
 nms_agent_id INTEGER NOT NULL REFERENCES nms_agent_registrations(id),
 node_type TEXT NOT NULL CHECK(node_type IN('oracle_central','lan_collector','router_agent')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 network_boundary_ref TEXT NOT NULL CHECK(length(network_boundary_ref)>0),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,nms_agent_id)
);
CREATE TABLE IF NOT EXISTS device_connection_paths (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES nms_connection_tenant(tenant_id),
 device_id INTEGER NOT NULL REFERENCES network_devices(id),
 priority INTEGER NOT NULL CHECK(priority BETWEEN 1 AND 1000000),
 is_enabled INTEGER NOT NULL DEFAULT 0 CHECK(is_enabled IN(0,1)),
 protocol TEXT NOT NULL CHECK(protocol IN('https_rest','api_ssl','binary_api','ssh','telnet','snmp_v1','snmp_v2c','snmp_v3','snmp_traps','outbound_agent','netconf','tr069')),
 transport_via TEXT NOT NULL CHECK(transport_via IN('direct_public','cf_tunnel','oracle_vpn','lan_collector','router_agent')),
 collector_node_id TEXT,
 task_scope TEXT NOT NULL DEFAULT 'all' CHECK(task_scope IN('all','monitoring_only','provisioning_only')),
 endpoint TEXT,
 endpoint_port INTEGER CHECK(endpoint_port BETWEEN 1 AND 65535),
 credential_source TEXT NOT NULL CHECK(credential_source IN('legacy_rest','legacy_router','encrypted','local_vault','agent','none')),
 credential_ciphertext TEXT,
 credential_ref TEXT,
 legacy_router_id INTEGER,
 legacy_mode_key TEXT,
 config_revision INTEGER NOT NULL DEFAULT 1 CHECK(config_revision>0),
 last_check_status TEXT NOT NULL DEFAULT 'untested' CHECK(last_check_status IN('untested','online','degraded','offline','identity_mismatch','pending')),
 last_latency_ms INTEGER CHECK(last_latency_ms>=0),
 last_checked_at INTEGER,
 last_seen_at INTEGER,
 verified_revision INTEGER,
 observed_fingerprint TEXT,
 last_error_code TEXT,
 UNIQUE(tenant_id,device_id,id), UNIQUE(tenant_id,device_id,priority),
 FOREIGN KEY(tenant_id,collector_node_id) REFERENCES collector_nodes(tenant_id,id),
 FOREIGN KEY(legacy_router_id,legacy_mode_key) REFERENCES mikrotik_router_connection_modes(router_id,mode_key),
 CHECK((legacy_router_id IS NULL)=(legacy_mode_key IS NULL)),
 CHECK((credential_source='encrypted' AND credential_ciphertext IS NOT NULL) OR (credential_source<>'encrypted' AND credential_ciphertext IS NULL)),
 CHECK(credential_source<>'local_vault' OR credential_ref IS NOT NULL),
 CHECK(credential_source NOT IN('legacy_rest','legacy_router') OR legacy_router_id IS NOT NULL),
 CHECK(is_enabled=0 OR (
   (transport_via IN('direct_public','cf_tunnel') AND protocol='https_rest' AND collector_node_id IS NULL AND endpoint IS NOT NULL)
   OR (transport_via IN('oracle_vpn','lan_collector','router_agent') AND collector_node_id IS NOT NULL)
 )),
 CHECK(protocol NOT IN('binary_api','telnet','snmp_v1','snmp_v2c') OR transport_via NOT IN('direct_public','cf_tunnel'))
);
CREATE INDEX IF NOT EXISTS idx_device_paths_rank ON device_connection_paths(tenant_id,device_id,is_enabled,priority);
CREATE TABLE IF NOT EXISTS nms_device_connection_policy (
 tenant_id TEXT NOT NULL REFERENCES nms_connection_tenant(tenant_id),
 device_id INTEGER NOT NULL REFERENCES network_devices(id),
 unified_enabled INTEGER NOT NULL DEFAULT 0 CHECK(unified_enabled IN(0,1)),
 failover_mode TEXT NOT NULL DEFAULT 'AUTO' CHECK(failover_mode IN('AUTO','MANUAL')),
 forced_connection_id TEXT,
 action_routing_mode TEXT NOT NULL DEFAULT 'auto' CHECK(action_routing_mode IN('auto','split','split_by_capability')),
 monitoring_path_id TEXT,
 provisioning_path_id TEXT,
 expected_fingerprint TEXT,
 policy_revision INTEGER NOT NULL DEFAULT 1 CHECK(policy_revision>0),
 last_config_request_id TEXT,
 PRIMARY KEY(tenant_id,device_id),
 FOREIGN KEY(tenant_id,device_id,forced_connection_id) REFERENCES device_connection_paths(tenant_id,device_id,id),
 FOREIGN KEY(tenant_id,device_id,monitoring_path_id) REFERENCES device_connection_paths(tenant_id,device_id,id),
 FOREIGN KEY(tenant_id,device_id,provisioning_path_id) REFERENCES device_connection_paths(tenant_id,device_id,id),
 CHECK((failover_mode='MANUAL' AND forced_connection_id IS NOT NULL) OR (failover_mode='AUTO' AND forced_connection_id IS NULL)),
 CHECK((action_routing_mode IN('auto','split') AND monitoring_path_id IS NULL AND provisioning_path_id IS NULL) OR (action_routing_mode='split_by_capability' AND monitoring_path_id IS NOT NULL AND provisioning_path_id IS NOT NULL)),
 CHECK(failover_mode<>'MANUAL' OR action_routing_mode IN('auto','split') OR (monitoring_path_id=forced_connection_id AND provisioning_path_id=forced_connection_id)),
 CHECK(unified_enabled=0 OR expected_fingerprint IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS nms_connection_path_capabilities (
 tenant_id TEXT NOT NULL, device_id INTEGER NOT NULL, path_id TEXT NOT NULL,
 config_revision INTEGER NOT NULL,
 capability TEXT NOT NULL CHECK(capability IN('identity','pppoe_active','onu_optical','pppoe_create','pppoe_set_enabled','switch_port_set','onu_reboot')),
 PRIMARY KEY(tenant_id,device_id,path_id,config_revision,capability),
 FOREIGN KEY(tenant_id,device_id,path_id) REFERENCES device_connection_paths(tenant_id,device_id,id)
);
CREATE TABLE IF NOT EXISTS nms_active_connection_paths (
 tenant_id TEXT NOT NULL,device_id INTEGER NOT NULL,capability TEXT NOT NULL,path_id TEXT NOT NULL,config_revision INTEGER NOT NULL,confirmed_at INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,device_id,capability),
 FOREIGN KEY(tenant_id,device_id,path_id) REFERENCES device_connection_paths(tenant_id,device_id,id)
);
CREATE VIEW IF NOT EXISTS nms_unified_device_settings AS
SELECT d.id AS device_id,p.tenant_id,p.unified_enabled,lower(p.failover_mode) AS connection_mode,
 p.forced_connection_id AS pinned_path_id,p.action_routing_mode,p.monitoring_path_id,p.provisioning_path_id,
 p.expected_fingerprint,p.policy_revision
FROM network_devices d JOIN nms_device_connection_policy p ON p.device_id=d.id;
-- No tenant identity is automatically seeded. No device or legacy path is imported here.
