-- Extensible HRM device catalog. New vendors and models are data records;
-- a live connector must be implemented and tested before a profile is activated.
ALTER TABLE hrm_attendance_devices ADD COLUMN vendor_label TEXT;
ALTER TABLE hrm_attendance_devices ADD COLUMN firmware_version TEXT;
ALTER TABLE hrm_attendance_devices ADD COLUMN adapter_code TEXT;
ALTER TABLE hrm_attendance_devices ADD COLUMN protocol_config_json TEXT;
ALTER TABLE hrm_attendance_devices ADD COLUMN last_error TEXT;
CREATE TABLE IF NOT EXISTS hrm_device_adapters (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 adapter_code TEXT NOT NULL UNIQUE,
 vendor_name TEXT NOT NULL,
 model_pattern TEXT,
 protocol_name TEXT NOT NULL DEFAULT 'to_be_configured',
 transport TEXT NOT NULL DEFAULT 'on_premise_agent',
 capabilities_json TEXT NOT NULL DEFAULT '[]',
 adapter_version TEXT,
 implementation_status TEXT NOT NULL DEFAULT 'planned' CHECK(implementation_status IN ('planned','testing','available','disabled')),
 is_enabled INTEGER NOT NULL DEFAULT 1,
 notes TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_adapter_vendor ON hrm_device_adapters(vendor_name,is_enabled);
INSERT OR IGNORE INTO hrm_device_adapters(adapter_code,vendor_name,protocol_name,transport,capabilities_json,implementation_status,notes) VALUES
 ('zkteco-generic','ZKTeco','model_specific_sdk_or_push','on_premise_agent','["attendance_pull","attendance_push"]','planned','Exact protocol depends on terminal model and firmware.'),
 ('hikvision-generic','Hikvision','model_specific_isapi_or_sdk','on_premise_agent','["attendance_pull","event_push"]','planned','Exact protocol depends on terminal model, firmware and enabled services.'),
 ('generic-csv-import','Generic / CSV','csv_import','manual_import','["attendance_import"]','available','Validated CSV mapping required before import.'),
 ('mobile-gps','Mobile GPS','browser_geolocation','mobile_gps','["gps_check_in","gps_check_out"]','available','Browser GPS self-attendance; not biometric verification.');
