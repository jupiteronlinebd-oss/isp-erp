-- Verified device attendance sources. No existing biometric data or payroll records are modified.
ALTER TABLE hrm_attendance_devices ADD COLUMN ingest_enabled INTEGER NOT NULL DEFAULT 0 CHECK(ingest_enabled IN (0,1));
CREATE TABLE IF NOT EXISTS hrm_device_employee_mappings (
 device_id INTEGER NOT NULL REFERENCES hrm_attendance_devices(id) ON DELETE CASCADE,
 external_employee_id TEXT NOT NULL,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 created_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(device_id, external_employee_id),
 UNIQUE(device_id, staff_id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_device_employee_staff ON hrm_device_employee_mappings(staff_id);
CREATE INDEX IF NOT EXISTS idx_hrm_events_source_staff_time ON hrm_attendance_events(source,staff_id,occurred_at);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.devices.enroll','hrm','device_enroll','Enroll outbound attendance connectors and map device employee IDs'),
 ('hrm.attendance.events.view','hrm','attendance_events_view','View source-wise attendance evidence with branch-based staff scope');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('hrm.devices.enroll','hrm.attendance.events.view')
WHERE r.role_key IN ('admin','super_admin','hr_manager');
