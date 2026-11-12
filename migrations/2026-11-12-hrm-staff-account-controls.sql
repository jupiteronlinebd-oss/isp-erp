-- Employee account login controls are separate from employment status and internal Staff PK.
-- Existing accounts without a row keep their existing enabled behavior.
CREATE TABLE IF NOT EXISTS hrm_staff_account_controls (
 staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
 login_id TEXT COLLATE NOCASE UNIQUE,
 login_enabled INTEGER NOT NULL DEFAULT 1 CHECK(login_enabled IN (0,1)),
 revoked_after_ms INTEGER NOT NULL DEFAULT 0 CHECK(revoked_after_ms>=0),
 password_created_at TEXT,
 password_reset_required INTEGER NOT NULL DEFAULT 0 CHECK(password_reset_required IN (0,1)),
 changed_by INTEGER REFERENCES staff(id),
 changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_staff_account_login ON hrm_staff_account_controls(login_id);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.account.view','hrm','staff_account_view','View employee login ID and account status'),
 ('hrm.staff.account.manage','hrm','staff_account_manage','Change individual staff Login ID, reset password, enable/disable login and revoke sessions'),
 ('hrm.staff.activity.view','hrm','staff_activity_view','View employee login and access audit log scoped by Branch/POP');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin')
 AND p.permission_key IN ('hrm.staff.account.view','hrm.staff.account.manage','hrm.staff.activity.view');
