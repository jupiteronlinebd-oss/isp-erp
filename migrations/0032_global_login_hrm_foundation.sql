-- Global login identity fields and HRM attendance/device/payroll foundation.
ALTER TABLE staff_login_activity ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'staff' CHECK(actor_type IN ('staff','customer','system'));
ALTER TABLE staff_login_activity ADD COLUMN actor_id TEXT;
ALTER TABLE staff_login_activity ADD COLUMN actor_label TEXT;
ALTER TABLE staff_login_activity ADD COLUMN actor_identifier TEXT;
CREATE INDEX IF NOT EXISTS idx_login_activity_actor ON staff_login_activity(actor_type, actor_id, created_at);

CREATE TABLE IF NOT EXISTS hrm_attendance_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_name TEXT NOT NULL,
  vendor TEXT NOT NULL CHECK(vendor IN ('ZKTeco','Hikvision','Mobile GPS','Other')),
  model TEXT,
  serial_number TEXT,
  device_uid TEXT NOT NULL UNIQUE,
  branch_name TEXT,
  location_name TEXT,
  connection_mode TEXT NOT NULL DEFAULT 'on_premise_agent' CHECK(connection_mode IN ('on_premise_agent','mobile_gps','manual_import')),
  endpoint_url TEXT,
  credential_ciphertext TEXT,
  device_token_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','offline','disabled')),
  last_sync_at TEXT,
  created_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_devices_vendor_status ON hrm_attendance_devices(vendor,status);

CREATE TABLE IF NOT EXISTS hrm_attendance_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER REFERENCES hrm_attendance_devices(id) ON DELETE SET NULL,
  external_event_id TEXT,
  staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  occurred_at TEXT NOT NULL,
  punch_type TEXT NOT NULL CHECK(punch_type IN ('check_in','check_out','break_start','break_end','unknown')),
  source TEXT NOT NULL CHECK(source IN ('ZKTeco','Hikvision','Mobile GPS','manual')),
  latitude REAL,
  longitude REAL,
  location_accuracy REAL,
  raw_payload_json TEXT,
  processing_status TEXT NOT NULL DEFAULT 'pending' CHECK(processing_status IN ('pending','processed','unmatched','rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(device_id,external_event_id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_events_staff_time ON hrm_attendance_events(staff_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_hrm_events_status_time ON hrm_attendance_events(processing_status,occurred_at);

CREATE TABLE IF NOT EXISTS hrm_payroll_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_name TEXT NOT NULL,
  monthly_working_days REAL NOT NULL DEFAULT 26,
  standard_work_hours REAL NOT NULL DEFAULT 8,
  overtime_multiplier REAL NOT NULL DEFAULT 1.5,
  absent_deduction_enabled INTEGER NOT NULL DEFAULT 1,
  late_grace_minutes INTEGER NOT NULL DEFAULT 10,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO hrm_payroll_rules(rule_name,is_default) SELECT 'Default monthly payroll rule',1
WHERE NOT EXISTS (SELECT 1 FROM hrm_payroll_rules WHERE is_default=1);

ALTER TABLE payroll ADD COLUMN period_start TEXT;
ALTER TABLE payroll ADD COLUMN period_end TEXT;
ALTER TABLE payroll ADD COLUMN present_days REAL NOT NULL DEFAULT 0;
ALTER TABLE payroll ADD COLUMN absent_days REAL NOT NULL DEFAULT 0;
ALTER TABLE payroll ADD COLUMN overtime_hours REAL NOT NULL DEFAULT 0;
ALTER TABLE payroll ADD COLUMN generated_at TEXT;
ALTER TABLE payroll ADD COLUMN generated_by INTEGER REFERENCES staff(id) ON DELETE SET NULL;

-- HRM permissions are granted to built-in administrators by default.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.devices.view','hrm','devices_view','View attendance device registry and sync status'),
 ('hrm.devices.manage','hrm','devices_manage','Register and manage attendance devices'),
 ('hrm.payroll.view','hrm','payroll_view','View staff payroll drafts'),
 ('hrm.payroll.generate','hrm','payroll_generate','Generate pending payroll drafts');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p
 ON p.permission_key IN ('hrm.devices.view','hrm.devices.manage','hrm.payroll.view','hrm.payroll.generate')
WHERE r.role_key IN ('admin','super_admin');

ALTER TABLE payroll ADD COLUMN approved_by INTEGER REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE payroll ADD COLUMN approved_at TEXT;
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.attendance.self','hrm','attendance_self','Record and view own GPS-verified attendance'),
 ('hrm.payroll.approve','hrm','payroll_approve','Approve generated payroll drafts');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('hrm.attendance.self')
WHERE r.role_key IN ('manager','hr_manager','accounts','billing_staff','support_staff','network_engineer','viewer');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('hrm.payroll.view','hrm.payroll.generate','hrm.payroll.approve','hrm.devices.view','hrm.devices.manage')
WHERE r.role_key IN ('hr_manager');

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.view','hrm','view','Open HRM workspace and own attendance page');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='hrm.view'
WHERE r.role_key IN ('manager','hr_manager','accounts','billing_staff','support_staff','network_engineer','viewer');

-- Extensible device catalog: add new vendors/models/adapters as data, without
-- rebuilding the HRM device registry or changing the device form/API.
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
  implementation_status TEXT NOT NULL DEFAULT 'planned'
    CHECK(implementation_status IN ('planned','testing','available','disabled')),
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
