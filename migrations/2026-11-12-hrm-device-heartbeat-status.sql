-- Attendance hardware online/offline is derived from real, authenticated connector probes.
-- Additive migration; never reclassify historical device punches or payroll data.
ALTER TABLE hrm_attendance_devices ADD COLUMN last_heartbeat_at TEXT;
ALTER TABLE hrm_attendance_devices ADD COLUMN last_probe_online INTEGER CHECK(last_probe_online IN (0,1));
ALTER TABLE hrm_attendance_devices ADD COLUMN last_probe_at TEXT;
ALTER TABLE hrm_attendance_devices ADD COLUMN last_state_change_at TEXT;
CREATE INDEX IF NOT EXISTS idx_hrm_device_last_heartbeat ON hrm_attendance_devices(ingest_enabled,last_heartbeat_at);

CREATE TABLE IF NOT EXISTS hrm_device_status_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 device_id INTEGER NOT NULL REFERENCES hrm_attendance_devices(id) ON DELETE CASCADE,
 reported_online INTEGER NOT NULL CHECK(reported_online IN (0,1)),
 probed_at TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT (datetime('now')),
 reason TEXT NOT NULL CHECK(reason IN ('verified_probe','connector_probe_failed')),
 UNIQUE(device_id,probed_at)
);
CREATE INDEX IF NOT EXISTS idx_hrm_device_status_history ON hrm_device_status_events(device_id,received_at DESC);
