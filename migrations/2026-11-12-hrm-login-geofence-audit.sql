-- Additive employee login geofence policy and audit. Never mutate historical login or attendance rows.
CREATE TABLE IF NOT EXISTS staff_geo_login_policies (
 staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
 mode TEXT NOT NULL DEFAULT 'alert' CHECK(mode IN ('disabled','alert','block')),
 updated_by_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS staff_geo_login_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
 policy_mode TEXT NOT NULL CHECK(policy_mode IN ('disabled','alert','block')),
 verdict TEXT NOT NULL CHECK(verdict IN ('inside','outside','boundary_uncertain','low_accuracy','no_sites','skipped')),
 decision TEXT NOT NULL CHECK(decision IN ('allow','alert','block')),
 latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 accuracy_m REAL NOT NULL CHECK(accuracy_m>0),
 nearest_location_id INTEGER REFERENCES hrm_attendance_locations(id) ON DELETE SET NULL,
 nearest_distance_m REAL,
 ip_address TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_staff_geo_login_events_staff_time ON staff_geo_login_events(staff_id,created_at);
CREATE INDEX IF NOT EXISTS idx_staff_geo_login_events_decision_time ON staff_geo_login_events(decision,created_at);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('security.geofence.view','security','geofence_view','View authorized employee login geofence alerts and policies'),
 ('security.geofence.manage','security','geofence_manage','Configure employee login geofence policies');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('security.geofence.view','security.geofence.manage')
WHERE r.role_key IN ('admin','super_admin');

-- Sampled session-location records: location is verified every 20 seconds while ERP is in use;
-- store a checkpoint at most once per 5 minutes, plus meaningful geofence changes.
CREATE TABLE IF NOT EXISTS staff_geo_session_checkpoints (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
 event_type TEXT NOT NULL DEFAULT 'location_verified' CHECK(event_type IN ('location_verified','geofence_alert','geofence_block')),
 verdict TEXT NOT NULL CHECK(verdict IN ('inside','outside','boundary_uncertain','low_accuracy','no_sites','skipped')),
 latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 accuracy_m REAL NOT NULL CHECK(accuracy_m>0),
 nearest_location_id INTEGER REFERENCES hrm_attendance_locations(id) ON DELETE SET NULL,
 ip_address TEXT NOT NULL,
 occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_geo_session_checkpoints_staff_time ON staff_geo_session_checkpoints(staff_id,occurred_at);

-- D1 is authoritative for 60-second GPS freshness. KV propagation delay is not
-- reliable for hard timeouts. Store a digest, never the bearer session cookie.
CREATE TABLE IF NOT EXISTS staff_geo_active_sessions (
 session_digest TEXT PRIMARY KEY,
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
 last_verified_ms INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_staff_geo_active_sessions_staff ON staff_geo_active_sessions(staff_id);
