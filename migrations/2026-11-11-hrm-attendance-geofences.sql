-- Additive mobile attendance geofence configuration. No changes to existing punches.
CREATE TABLE IF NOT EXISTS hrm_attendance_locations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 radius_m INTEGER NOT NULL CHECK(radius_m BETWEEN 50 AND 5000),
 branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 updated_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_attendance_locations_branch ON hrm_attendance_locations(branch_id,is_active);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.attendance.locations.manage','hrm','attendance_locations_manage','Manage approved mobile attendance locations');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='hrm.attendance.locations.manage'
WHERE r.role_key IN ('admin','super_admin','hr_manager');
