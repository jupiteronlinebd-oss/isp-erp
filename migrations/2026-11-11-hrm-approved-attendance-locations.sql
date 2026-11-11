-- HRM geofences: additive schema, no historical attendance or payroll modifications.
-- Sites must be explicitly assigned to each staff member; an unassigned site allows nobody to punch.
CREATE TABLE IF NOT EXISTS hrm_attendance_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
  longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
  radius_m INTEGER NOT NULL DEFAULT 200 CHECK(radius_m BETWEEN 50 AND 2000),
  max_accuracy_meters INTEGER NOT NULL DEFAULT 100 CHECK(max_accuracy_meters BETWEEN 10 AND 200),
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_by INTEGER NOT NULL REFERENCES staff(id),
  updated_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_attendance_locations_active ON hrm_attendance_locations(is_active,branch_id);
CREATE TABLE IF NOT EXISTS hrm_attendance_location_staff (
  location_id INTEGER NOT NULL REFERENCES hrm_attendance_locations(id) ON DELETE CASCADE,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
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
  location_id INTEGER REFERENCES hrm_attendance_locations(id) ON DELETE SET NULL,
  distance_meters REAL,
  outcome TEXT NOT NULL CHECK(outcome IN ('accepted','rejected')),
  reason TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_location_attempt_staff_time ON hrm_attendance_location_attempts(staff_id,occurred_at DESC);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.attendance.locations.manage','hrm','attendance_locations_manage','Manage approved attendance locations and staff assignments');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='hrm.attendance.locations.manage'
WHERE r.role_key IN ('admin','super_admin','hr_manager');

-- One accepted mobile punch per staff / day / punch type; existing device records stay intact.
CREATE UNIQUE INDEX IF NOT EXISTS idx_hrm_mobile_punch_identity
ON hrm_attendance_events(staff_id,source,external_event_id)
WHERE source='Mobile GPS' AND external_event_id IS NOT NULL;
