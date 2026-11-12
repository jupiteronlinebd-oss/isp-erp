-- Additive private R2 archive manifest; never remove historical login/attendance rows on migration.
CREATE TABLE IF NOT EXISTS hrm_security_archive_progress(
 source TEXT PRIMARY KEY CHECK(source IN ('staff_login_activity','staff_geo_login_events','staff_geo_session_checkpoints','hrm_attendance_events','erp_audit_logs')),
 last_id INTEGER NOT NULL DEFAULT 0 CHECK(last_id>=0),
 last_archived_at TEXT,
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS hrm_security_archive_manifests(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 source TEXT NOT NULL,
 first_id INTEGER NOT NULL,
 last_id INTEGER NOT NULL,
 records INTEGER NOT NULL CHECK(records>0),
 r2_key TEXT NOT NULL UNIQUE,
 sha256 TEXT NOT NULL,
 earliest_event_time TEXT,
 latest_event_time TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(source,first_id,last_id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_security_archive_manifest_time ON hrm_security_archive_manifests(source,created_at);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.activity.export','hrm','activity_export','Export authorized scoped employee login, GPS and ERP audit records');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='hrm.staff.activity.export'
WHERE r.role_key IN ('admin','super_admin');
