#!/usr/bin/env python3
"""Isolated additive HRM staff security migration checks. No production D1 touched."""
from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
conn=sqlite3.connect(":memory:")
conn.execute("PRAGMA foreign_keys=ON")
conn.executescript("""
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,phone TEXT);
CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT UNIQUE);
CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
INSERT INTO roles VALUES (1,'admin'),(2,'super_admin'),(3,'hr_manager');
INSERT INTO staff VALUES(1,'HR Admin','admin@example.invalid',NULL),(2,'Staff One','one@example.invalid','01700000001'),(3,'Staff Two','two@example.invalid','01700000002');
""")
names=[
 "2026-11-12-hrm-legacy-employee-import.sql",
 "2026-11-12-hrm-staff-profiles-documents-scoped-onboarding.sql",
 "2026-11-12-hrm-employee-permission-overrides.sql",
 "2026-11-12-hrm-staff-account-security.sql",
]
for name in names:
 conn.executescript((ROOT/"migrations"/name).read_text())
def columns(table):
 return {col[1] for col in conn.execute("PRAGMA table_info("+table+")")}
assert {"employee_code","employee_name","linked_staff_id","review_status"}<=columns("hrm_legacy_employee_imports")
assert {"employee_code","office_phone","designation","position_name","remarks"}<=columns("hrm_staff_profiles")
assert {"staff_id","document_type","title","notes","original_filename","content_type","byte_size","sha256","r2_key","expires_on","uploaded_by","created_at"}<=columns("hrm_staff_documents")
assert {"staff_id","permission_id","allowed","changed_by","changed_at"}<=columns("hrm_staff_permission_overrides")
assert {"staff_id","login_id","login_enabled","revoked_after_ms","password_created_at"}<=columns("hrm_staff_account_controls")
conn.execute("INSERT INTO hrm_staff_account_controls(staff_id,login_id) VALUES(2,'staff_one')")
try:
 conn.execute("INSERT INTO hrm_staff_account_controls(staff_id,login_id) VALUES(3,'staff_one')")
 raise AssertionError("Duplicate login IDs accepted")
except sqlite3.IntegrityError:
 pass
conn.execute("INSERT INTO hrm_staff_profiles(staff_id,employee_code) VALUES(2,'E0001')")
try:
 conn.execute("INSERT INTO hrm_staff_profiles(staff_id,employee_code) VALUES(3,'e0001')")
 raise AssertionError("Duplicate case-insensitive employee IDs accepted")
except sqlite3.IntegrityError:
 pass
conn.execute("INSERT INTO hrm_staff_documents(staff_id,document_type,title,original_filename,content_type,byte_size,sha256,r2_key,uploaded_by) VALUES(2,'cv','Private CV','cv.pdf','application/pdf',1024,'sha256','hrm/staff-private/2/test.pdf',1)")
permission=conn.execute("SELECT id FROM permissions WHERE permission_key='hrm.staff.permissions.manage'").fetchone()[0]
conn.execute("INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by) VALUES(2,?,?,1)",(permission,0))
assert conn.execute("SELECT allowed FROM hrm_staff_permission_overrides WHERE staff_id=2").fetchone()[0]==0
assert conn.execute("PRAGMA foreign_key_check").fetchall()==[]
print("HRM legacy staff import, scoped HR profiles, staff documents, account security and individual permissions migration: PASS")
