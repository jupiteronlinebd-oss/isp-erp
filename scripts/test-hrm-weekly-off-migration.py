"""Isolated, additive migration integrity check with Python's SQLite (no D1/prod changes)."""
from pathlib import Path
import sqlite3
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT UNIQUE);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,UNIQUE(role_id,permission_id));
 INSERT INTO staff(id) VALUES (1),(2);
 INSERT INTO roles(id,role_key) VALUES (1,'admin'),(2,'super_admin'),(3,'hr_manager'),(4,'viewer');
""")
sql = Path("migrations/2026-11-12-hrm-weekly-off-comp-off.sql").read_text()
db.executescript(sql)
db.executescript(sql)
db.execute("INSERT INTO hrm_weekly_off_roster(staff_id,weekday,effective_from,created_by) VALUES(1,5,'2026-11-12',2)")
db.execute("INSERT INTO hrm_comp_off_credits(staff_id,work_date,approved_by) VALUES(1,'2026-11-13',2)")
assert db.execute("SELECT COUNT(*) FROM hrm_comp_off_credits").fetchone()[0]==1
try:
 db.execute("INSERT INTO hrm_comp_off_credits(staff_id,work_date,approved_by) VALUES(1,'2026-11-13',2)")
 raise AssertionError("Duplicate comp off credit was allowed")
except sqlite3.IntegrityError: pass
try:
 db.execute("INSERT INTO hrm_weekly_off_roster(staff_id,weekday,effective_from,created_by) VALUES(1,8,'2026-12-01',2)")
 raise AssertionError("Invalid weekday allowed")
except sqlite3.IntegrityError: pass
assert db.execute("SELECT COUNT(*) FROM role_permissions WHERE allowed=1").fetchone()[0]==6
print("HRM additive migration tests: PASS")
