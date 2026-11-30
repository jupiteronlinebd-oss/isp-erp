-- Additive extension to the existing HRM device inventory, not a second punch engine.
CREATE TABLE IF NOT EXISTS biometric_attendance_devices(
 tenant_id TEXT NOT NULL, device_id INTEGER NOT NULL REFERENCES hrm_attendance_devices(id),
 device_brand TEXT NOT NULL CHECK(device_brand IN ('ZKTECO_ADMS','HIKVISION_ISAPI','LAN_COLLECTOR_PULL','GENERIC_WEBHOOK')),
 device_serial_number TEXT NOT NULL CHECK(length(device_serial_number) BETWEEN 1 AND 120),
 device_token_hash TEXT NOT NULL UNIQUE CHECK(length(device_token_hash)=64 AND device_token_hash NOT GLOB '*[^0-9a-f]*'),
 assigned_branch_id INTEGER REFERENCES branches(id),
 local_ip TEXT, local_port INTEGER CHECK(local_port BETWEEN 1 AND 65535),
 is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
 last_heartbeat_at INTEGER, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_by INTEGER NOT NULL REFERENCES staff(id), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
 PRIMARY KEY(tenant_id,device_id), UNIQUE(tenant_id,device_serial_number),
 CHECK(device_brand='LAN_COLLECTOR_PULL' OR (local_ip IS NULL AND local_port IS NULL))
);
-- The staff row and existing per-device map are retained. This projection gives
-- the tenant-wide staff PIN a unique identity for the opt-in connector only.
CREATE TABLE IF NOT EXISTS hrm_biometric_staff_ids(
 tenant_id TEXT NOT NULL, staff_id INTEGER NOT NULL REFERENCES staff(id),
 device_user_id TEXT NOT NULL CHECK(length(device_user_id) BETWEEN 1 AND 32),
 PRIMARY KEY(tenant_id,device_user_id), UNIQUE(tenant_id,staff_id)
);
CREATE TABLE IF NOT EXISTS hrm_biometric_connector_rate(
 tenant_id TEXT NOT NULL, device_id INTEGER NOT NULL, window INTEGER NOT NULL, used INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,device_id), FOREIGN KEY(tenant_id,device_id) REFERENCES biometric_attendance_devices(tenant_id,device_id)
);
-- Bounded, redacted rejection buckets. No token, SN, payload, staff ID or client IP.
CREATE TABLE IF NOT EXISTS hrm_biometric_connector_rejections(
 tenant_id TEXT NOT NULL, minute INTEGER NOT NULL, endpoint TEXT NOT NULL,
 rejected_count INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,minute,endpoint)
);
-- A machine ID is tenant-wide for this connector. Don't silently invalidate
-- existing downstream physical mappings if an admin tries to change it.
CREATE TRIGGER IF NOT EXISTS hrm_biometric_staff_pin_in_use
BEFORE UPDATE OF device_user_id ON hrm_biometric_staff_ids
WHEN NEW.device_user_id<>OLD.device_user_id AND EXISTS(
 SELECT 1 FROM hrm_device_employee_mappings m JOIN biometric_attendance_devices d
 ON m.device_id=d.device_id AND d.tenant_id=OLD.tenant_id
 WHERE m.staff_id=OLD.staff_id AND m.external_employee_id=OLD.device_user_id
)
BEGIN
 SELECT RAISE(ABORT,'Secure machine ID already mapped. Remove stale device mappings first.');
END;
