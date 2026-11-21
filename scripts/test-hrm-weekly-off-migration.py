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
review_sql = Path("migrations/2026-11-21-hrm-attendance-day-review.sql").read_text()
db.executescript(review_sql)
db.executescript(review_sql)
db.execute("INSERT INTO hrm_attendance_day_reviews(staff_id,work_date,decision,reason,reviewed_by) VALUES(1,'2026-11-13','present','Confirmed with field supervisor',2)")
assert db.execute("SELECT COUNT(*) FROM hrm_attendance_day_reviews").fetchone()[0]==1
try:
 db.execute("INSERT INTO hrm_attendance_day_reviews(staff_id,work_date,decision,reason,reviewed_by) VALUES(1,'2026-11-13','absent','No punch',2)")
 raise AssertionError("A second conflicting decision for the same staff/day was allowed")
except sqlite3.IntegrityError: pass
try:
 db.execute("INSERT INTO hrm_attendance_day_reviews(staff_id,work_date,decision,reason,reviewed_by) VALUES(1,'2026-11-14','unknown','Short',2)")
 raise AssertionError("Invalid review decision was allowed")
except sqlite3.IntegrityError: pass
db.executescript("CREATE TABLE payroll_test(staff_id INTEGER,month TEXT,status TEXT,PRIMARY KEY(staff_id,month)); CREATE TABLE audit_test(action TEXT);")
for _ in range(2):
 db.execute("INSERT OR IGNORE INTO payroll_test(staff_id,month,status) VALUES(1,'2026-11','pending')")
 db.execute("INSERT INTO audit_test(action) SELECT 'hrm.payroll.draft.generated' WHERE changes()=1")
assert db.execute("SELECT COUNT(*) FROM payroll_test").fetchone()[0]==1
assert db.execute("SELECT COUNT(*) FROM audit_test").fetchone()[0]==1, "Only newly inserted payroll drafts receive generation audit entries"
print("HRM additive migration tests: PASS")
