"""SQLite-only HRM device heartbeat migration regression tests, never touches production."""
import sqlite3
from pathlib import Path
db=sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE hrm_attendance_devices (
 id INTEGER PRIMARY KEY,device_name TEXT,vendor TEXT,ingest_enabled INTEGER DEFAULT 0,
 device_uid TEXT,status TEXT,last_sync_at TEXT,updated_at TEXT,last_error TEXT
);
INSERT INTO hrm_attendance_devices(id,device_name,vendor,ingest_enabled,device_uid,status)
 VALUES(1,'Test ZKTeco','ZKTeco',1,'local-test-123','pending');
""")
sql=Path("migrations/2026-11-12-hrm-device-heartbeat-status.sql").read_text()
db.executescript(sql)
db.execute("UPDATE hrm_attendance_devices SET last_heartbeat_at=datetime('now'),last_probe_online=1,last_probe_at='2026-11-12T08:00:00.000Z',status='active' WHERE id=1")
assert db.execute("SELECT last_probe_online FROM hrm_attendance_devices WHERE id=1").fetchone()==(1,)
db.execute("INSERT INTO hrm_device_status_events(device_id,reported_online,probed_at,reason) VALUES(1,1,'2026-11-12T08:00:00.000Z','verified_probe')")
try:
 db.execute("INSERT INTO hrm_device_status_events(device_id,reported_online,probed_at,reason) VALUES(1,1,'2026-11-12T08:00:00.000Z','verified_probe')")
 raise AssertionError("Duplicate device probe recorded")
except sqlite3.IntegrityError: pass
try:
 db.execute("INSERT INTO hrm_device_status_events(device_id,reported_online,probed_at,reason) VALUES(1,2,'2026-11-12T08:01:00.000Z','verified_probe')")
 raise AssertionError("Invalid probe state accepted")
except sqlite3.IntegrityError: pass
print("HRM device heartbeat migration tests: PASS")
