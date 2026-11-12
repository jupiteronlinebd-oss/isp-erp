"""Isolated security archive migration and repeatability test. Never touches production."""
import sqlite3
from pathlib import Path
db=sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT UNIQUE);
CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,UNIQUE(role_id,permission_id));
INSERT INTO roles(id,role_key) VALUES(1,'admin'),(2,'staff');
""")
migration=Path("migrations/2026-11-12-hrm-security-lifetime-archive.sql").read_text()
db.executescript(migration)
db.executescript(migration)
db.execute("INSERT INTO hrm_security_archive_progress(source,last_id) VALUES('staff_login_activity',50)")
db.execute("""INSERT INTO hrm_security_archive_manifests(source,first_id,last_id,records,r2_key,sha256)
VALUES('staff_login_activity',1,50,50,'hrm/audit.jsonl',?)""",('a'*64,))
assert db.execute("SELECT last_id FROM hrm_security_archive_progress").fetchone()[0]==50
assert db.execute("SELECT COUNT(*) FROM hrm_security_archive_manifests").fetchone()[0]==1
assert db.execute("""SELECT COUNT(*) FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id JOIN roles r ON r.id=rp.role_id
 WHERE r.role_key='staff' AND p.permission_key='hrm.staff.activity.export'""").fetchone()[0]==0
print("HRM lifetime archive manifest migration repeatability and permission test passed")
