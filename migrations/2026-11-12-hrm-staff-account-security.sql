-- Staff account control separate from employment status: disabling login never erases HR, payroll or attendance.
CREATE TABLE IF NOT EXISTS hrm_staff_account_controls(
 staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
 login_enabled INTEGER NOT NULL DEFAULT 1 CHECK(login_enabled IN (0,1)),
 login_id TEXT UNIQUE COLLATE NOCASE,
 revoked_after_ms INTEGER NOT NULL DEFAULT 0 CHECK(revoked_after_ms>=0),
 password_created_at TEXT,
 session_generation INTEGER NOT NULL DEFAULT 0 CHECK(session_generation>=0),
 changed_by INTEGER REFERENCES staff(id),
 changed_at TEXT NOT NULL DEFAULT(datetime('now'))
);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.account.view','hrm','account_view','View staff account status and scoped security activity'),
 ('hrm.staff.account.manage','hrm','account_manage','Manage scoped staff login ID, enable/disable, and secure password reset'),
 ('hrm.staff.activity.view','hrm','activity_view','Read scoped employee login and permission change audit trail');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON
p.permission_key IN ('hrm.staff.account.view','hrm.staff.account.manage','hrm.staff.activity.view')
WHERE r.role_key IN ('admin','super_admin');
-- HR managers must be explicitly delegated credential and activity permissions by Admin.
