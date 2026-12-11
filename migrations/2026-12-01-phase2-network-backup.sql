-- On-demand encrypted device exports; existing ERP and frozen RouterOS backup
-- transports keep their contracts. Nothing is enabled by this migration.
CREATE TABLE IF NOT EXISTS network_config_backup_limits (
 tenant_id TEXT PRIMARY KEY,
 budget_bytes INTEGER NOT NULL DEFAULT 0 CHECK(budget_bytes BETWEEN 0 AND 1073741824),
 updated_by INTEGER REFERENCES staff(id),updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS network_config_backup_profiles (
 tenant_id TEXT NOT NULL,vendor_key TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 source_kind TEXT NOT NULL CHECK(source_kind IN ('manual','collector')),
 file_format TEXT NOT NULL CHECK(file_format IN ('text','json','xml')),
 adapter_key TEXT NOT NULL DEFAULT '',
 max_bytes INTEGER NOT NULL CHECK(max_bytes BETWEEN 1 AND 4194304),
 revision INTEGER NOT NULL DEFAULT 1,
 updated_by INTEGER NOT NULL REFERENCES staff(id),updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,vendor_key)
);
CREATE TABLE IF NOT EXISTS network_config_backup_requests (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,device_id INTEGER NOT NULL REFERENCES network_devices(id),
 vendor_key TEXT NOT NULL,profile_revision INTEGER NOT NULL,profile_json TEXT NOT NULL CHECK(json_valid(profile_json)),
 source_kind TEXT NOT NULL CHECK(source_kind IN ('manual','collector')),
 branch_id INTEGER,pop_id INTEGER,
 requested_by INTEGER NOT NULL REFERENCES staff(id),requested_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','leased','receiving','completed','failed','cancelled','expired')),
 reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0),
 agent_id INTEGER REFERENCES nms_agent_registrations(id),lease_hash TEXT,lease_until_ms INTEGER,
 plaintext_sha256 TEXT,receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
 completed_ms INTEGER,error_code TEXT,
 FOREIGN KEY(tenant_id,vendor_key) REFERENCES network_config_backup_profiles(tenant_id,vendor_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS network_config_backup_one_pending
 ON network_config_backup_requests(tenant_id,device_id) WHERE status IN ('pending','leased','receiving');
CREATE INDEX IF NOT EXISTS network_config_backup_history ON network_config_backup_requests(tenant_id,requested_ms DESC);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('backup.network.capture','backup','network_capture','Request or upload a configuration backup for an authorized network device'),
 ('backup.network.download','backup','network_download','Download an encrypted network configuration backup'),
 ('backup.network.profiles','backup','network_profiles','Manage tenant vendor capture profiles and explicit storage budget');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('backup.network.capture','backup.network.download','backup.network.profiles')
 WHERE r.role_key IN ('admin','super_admin');
