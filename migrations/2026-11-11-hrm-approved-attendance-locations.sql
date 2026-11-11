-- Admin/HR-approved GPS geofences for mobile attendance. Additive, no history rewrites.
CREATE TABLE IF NOT EXISTS hrm_attendance_locations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 radius_meters INTEGER NOT NULL DEFAULT 150 CHECK(radius_meters BETWEEN 30 AND 1000),
 max_accuracy_meters INTEGER NOT NULL DEFAULT 100 CHECK(max_accuracy_meters BETWEEN 10 AND 200),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_by INTEGER NOT NULL REFERENCES staff(id),
 updated_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_attendance_locations_active ON hrm_attendance_locations(is_active);
CREATE TABLE IF NOT EXISTS hrm_attendance_location_staff (
 location_id INTEGER NOT NULL REFERENCES hrm_attendance_locations(id),
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 assigned_by INTEGER NOT NULL REFERENCES staff(id),
 assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(location_id,staff_id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_attendance_location_staff ON hrm_attendance_location_staff(staff_id,location_id);
CREATE TABLE IF NOT EXISTS hrm_attendance_location_attempts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 punch_type TEXT NOT NULL CHECK(punch_type IN ('check_in','check_out')),
 occurred_at TEXT NOT NULL,
 gps_timestamp TEXT,
 latitude REAL NOT NULL,
 longitude REAL NOT NULL,
 accuracy_meters REAL NOT NULL,
 location_id INTEGER REFERENCES hrm_attendance_locations(id),
 distance_meters REAL,
 outcome TEXT NOT NULL CHECK(outcome IN ('accepted','rejected')),
 reason TEXT NOT NULL,
 ip TEXT,
 user_agent TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_location_attempt_staff_time ON hrm_attendance_location_attempts(staff_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_hrm_location_attempt_status_time ON hrm_attendance_location_attempts(outcome,occurred_at DESC);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.locations.manage','hrm','locations_manage','Create and manage approved mobile attendance locations and staff assignments');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE p.permission_key='hrm.locations.manage' AND r.role_key IN ('admin','super_admin','hr_manager');
