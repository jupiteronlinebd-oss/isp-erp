-- Stage 5A: additive tenant-scoped collector control plane.
-- Existing network_pppoe_sessions/network_nat_mappings remain canonical evidence.
-- Retention below is for the new local operational buffer, not existing regulatory evidence.
CREATE TABLE IF NOT EXISTS tenant_log_settings (
 tenant_id TEXT PRIMARY KEY NOT NULL,
 log_module_enabled INTEGER NOT NULL DEFAULT 1 CHECK(log_module_enabled IN (0,1)),
 local_btrc_disk_log_enabled INTEGER NOT NULL DEFAULT 0 CHECK(local_btrc_disk_log_enabled IN (0,1)),
 max_local_log_gb INTEGER NOT NULL DEFAULT 10 CHECK(max_local_log_gb BETWEEN 1 AND 100000),
 retention_days INTEGER NOT NULL DEFAULT 90 CHECK(retention_days BETWEEN 1 AND 3650),
 auto_purge_enabled INTEGER NOT NULL DEFAULT 1 CHECK(auto_purge_enabled IN (0,1)),
 alert_on_server_offline INTEGER NOT NULL DEFAULT 1 CHECK(alert_on_server_offline IN (0,1)),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tenant_log_servers (
 id TEXT PRIMARY KEY NOT NULL,
 tenant_id TEXT NOT NULL REFERENCES tenant_log_settings(tenant_id),
 server_name TEXT NOT NULL,
 os_type TEXT NOT NULL CHECK(os_type IN ('windows','ubuntu_linux','docker','external_syslog')),
 connection_mode TEXT NOT NULL CHECK(connection_mode IN ('local_lan','remote_public')),
 detected_lan_ip TEXT, detected_public_ip TEXT, listen_bind_ip TEXT NOT NULL,
 syslog_port INTEGER NOT NULL CHECK(syslog_port BETWEEN 1 AND 65535),
 query_api_port INTEGER NOT NULL CHECK(query_api_port BETWEEN 1 AND 65535),
 pairing_tag_token_encrypted TEXT NOT NULL,
 pairing_token_digest TEXT NOT NULL UNIQUE,
 priority_role TEXT NOT NULL CHECK(priority_role IN ('primary','backup')),
 max_storage_gb INTEGER NOT NULL CHECK(max_storage_gb BETWEEN 1 AND 100000),
 retention_days INTEGER NOT NULL DEFAULT 90 CHECK(retention_days BETWEEN 1 AND 3650),
 status TEXT NOT NULL DEFAULT 'offline' CHECK(status IN ('online','offline','degraded')),
 last_heartbeat_at TEXT,
 config_version INTEGER NOT NULL DEFAULT 1,
 applied_config_version INTEGER NOT NULL DEFAULT 0,
 offline_alert_pending INTEGER NOT NULL DEFAULT 0 CHECK(offline_alert_pending IN (0,1)),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(tenant_id,server_name)
);
CREATE UNIQUE INDEX IF NOT EXISTS tenant_log_primary_unique ON tenant_log_servers(tenant_id) WHERE priority_role='primary';
CREATE INDEX IF NOT EXISTS tenant_log_server_health ON tenant_log_servers(tenant_id,status,last_heartbeat_at,priority_role);
