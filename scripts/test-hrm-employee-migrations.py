"""Isolated migration compatibility tests; no remote D1/production staff data changed."""
import sqlite3
from pathlib import Path
db=sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT, email TEXT UNIQUE, role TEXT, is_active INTEGER);
CREATE TABLE roles (id INTEGER PRIMARY KEY, role_key TEXT UNIQUE,role_name TEXT);
CREATE TABLE permissions (id INTEGER PRIMARY KEY, permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
CREATE TABLE role_permissions (role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
CREATE TABLE staff_role_assignments (staff_id INTEGER,role_id INTEGER,assigned_by INTEGER,PRIMARY KEY(staff_id,role_id));
CREATE TABLE staff_login_activity (id INTEGER PRIMARY KEY,staff_id INTEGER,event_type TEXT);
CREATE TABLE erp_audit_logs (id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
INSERT INTO roles(id,role_key,role_name) VALUES(1,'admin','Admin'),(2,'super_admin','Super Admin'),(3,'hr_manager','HR Manager'),(4,'staff','Staff');
INSERT INTO staff(id,name,email,role,is_active) VALUES(1,'Main Admin','admin@example.invalid','admin',1),(2,'Demo Staff','staff@example.invalid','staff',1);
INSERT INTO permissions(permission_key,module,action,description) VALUES('hrm.view','hrm','view','HR');
""")
files=[
 "2026-11-12-hrm-dashboard-card-permissions.sql",
 "2026-11-12-hrm-employee-permission-overrides.sql",
 "2026-11-12-hrm-individual-permissions.sql",
 "2026-11-12-hrm-legacy-employee-import.sql",
 "2026-11-12-hrm-staff-account-controls.sql",
 "2026-11-12-hrm-staff-account-security.sql",
 "2026-11-12-hrm-staff-private-documents.sql",
 "2026-11-12-hrm-staff-profiles-documents-scoped-onboarding.sql"
]
for name in files:
 db.executescript((Path("migrations")/name).read_text())
assert db.execute("SELECT COUNT(*) FROM permissions WHERE module='dashboard.cards'").fetchone()[0]==20
db.execute("INSERT INTO hrm_staff_account_controls(staff_id,login_id) VALUES(2,'testemployee')")
try:
 db.execute("INSERT INTO hrm_staff_account_controls(staff_id,login_id) VALUES(1,'TESTEMPLOYEE')")
 raise AssertionError("Case-insensitive unique login constraint failed")
except sqlite3.IntegrityError:pass
key=db.execute("SELECT id FROM permissions WHERE permission_key='hrm.view'").fetchone()[0]
db.execute("INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by) VALUES(?,?,0,1)",(2,key))
assert db.execute("SELECT allowed FROM hrm_staff_permission_overrides WHERE staff_id=2").fetchone()==(0,)
db.execute("INSERT INTO hrm_staff_profiles(staff_id,employee_code) VALUES(2,'E0030')")
try:
 db.execute("INSERT INTO hrm_staff_profiles(staff_id,employee_code) VALUES(1,'e0030')")
 raise AssertionError("Duplicate employee codes were accepted")
except sqlite3.IntegrityError:pass
db.execute("INSERT INTO hrm_staff_documents(staff_id,document_type,title,original_filename,content_type,byte_size,sha256,r2_key,uploaded_by) VALUES(2,'cv','CV','cv.pdf','application/pdf',1200,'digest','hrm/staff-private/2/test.pdf',1)")
assert db.execute("SELECT COUNT(*) FROM hrm_staff_documents").fetchone()[0]==1
for name in files:
 # Executing all imported migrations twice must be safe.
 db.executescript((Path("migrations")/name).read_text())
assert db.execute("SELECT COUNT(*) FROM hrm_staff_documents").fetchone()[0]==1
print("HRM private documents/account/RBAC additive migration tests: PASS")
