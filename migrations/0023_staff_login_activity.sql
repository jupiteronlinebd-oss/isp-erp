CREATE TABLE IF NOT EXISTS staff_login_activity (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 event_type TEXT NOT NULL CHECK(event_type IN ('login','login_failed','logout','idle_timeout','password_reset')),
 ip_address TEXT NOT NULL,
 user_agent TEXT,
 latitude REAL,
 longitude REAL,
 location_accuracy REAL,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_staff_login_activity_staff_time ON staff_login_activity(staff_id, created_at);
CREATE INDEX IF NOT EXISTS idx_staff_login_activity_ip_time ON staff_login_activity(ip_address, created_at);
