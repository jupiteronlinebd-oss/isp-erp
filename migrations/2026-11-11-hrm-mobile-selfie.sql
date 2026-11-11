-- Secure R2-backed HR attendance selfie evidence, one private capture per mobile punch.
CREATE TABLE IF NOT EXISTS hrm_attendance_selfies (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 event_id INTEGER NOT NULL UNIQUE REFERENCES hrm_attendance_events(id) ON DELETE CASCADE,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 r2_key TEXT NOT NULL UNIQUE,
 mime_type TEXT NOT NULL DEFAULT 'image/jpeg' CHECK(mime_type='image/jpeg'),
 size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1024 AND 524288),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_attendance_selfie_staff ON hrm_attendance_selfies(staff_id,created_at DESC);
