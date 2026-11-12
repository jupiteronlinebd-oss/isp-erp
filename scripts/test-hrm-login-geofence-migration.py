"""Isolated SQLite test of additive geofence migration (no production access)."""
import sqlite3
from pathlib import Path
sql = Path("migrations/2026-11-12-hrm-login-geofence-audit.sql").read_text()
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE hrm_attendance_locations(id INTEGER PRIMARY KEY);
CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT UNIQUE);
CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,UNIQUE(role_id,permission_id));
INSERT INTO roles(id,role_key) VALUES(1,'admin'),(2,'staff');
INSERT INTO staff(id) VALUES(1),(2);
INSERT INTO hrm_attendance_locations(id) VALUES(3);
""")
db.executescript(sql)
db.executescript(sql)
db.execute("INSERT INTO staff_geo_login_policies(staff_id,mode) VALUES(2,'block')")
db.execute("""INSERT INTO staff_geo_login_events
(staff_id,policy_mode,verdict,decision,latitude,longitude,accuracy_m,nearest_location_id,nearest_distance_m,ip_address)
VALUES(2,'block','outside','block',23.7,90.4,22,3,4000,'127.0.0.1')""")
assert db.execute("SELECT mode FROM staff_geo_login_policies WHERE staff_id=2").fetchone()[0] == "block"
assert db.execute("SELECT COUNT(*) FROM staff_geo_login_events").fetchone()[0] == 1
db.execute("INSERT INTO staff_geo_active_sessions(session_digest,staff_id,last_verified_ms) VALUES(?,?,?)",("digest",2,123456789))
assert db.execute("SELECT last_verified_ms FROM staff_geo_active_sessions WHERE session_digest='digest'").fetchone()[0] == 123456789
db.execute("INSERT INTO staff_geo_session_checkpoints(staff_id,verdict,latitude,longitude,accuracy_m,ip_address) VALUES(2,'inside',23.7,90.4,15,'127.0.0.1')")
assert db.execute("SELECT COUNT(*) FROM staff_geo_session_checkpoints").fetchone()[0] == 1
assert db.execute("""SELECT COUNT(*) FROM role_permissions rp JOIN roles r ON r.id=rp.role_id
JOIN permissions p ON p.id=rp.permission_id WHERE r.role_key='staff' AND p.permission_key LIKE 'security.geofence.%'""").fetchone()[0] == 0
print("Isolated geofence migration and RBAC test passed")
