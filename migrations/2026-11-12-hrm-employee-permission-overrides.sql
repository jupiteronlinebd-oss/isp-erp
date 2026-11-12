-- Effective individual staff grants/denials overlay role permissions.
-- No existing staff role, account, payroll, customer or access scope is changed.
CREATE TABLE IF NOT EXISTS hrm_staff_permission_overrides (
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
 permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
 allowed INTEGER NOT NULL CHECK(allowed IN (0,1)),
 changed_by INTEGER NOT NULL REFERENCES staff(id),
 changed_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(staff_id,permission_id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_permission_staff ON hrm_staff_permission_overrides(staff_id);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.permissions.view','hrm','staff_permissions_view','View staff effective permissions and individual overrides inside authorized Branch/POP'),
 ('hrm.staff.permissions.manage','hrm','staff_permissions_manage','Set scoped, delegated staff permission overrides (protected access administrator-only)');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON
 p.permission_key IN ('hrm.staff.permissions.view','hrm.staff.permissions.manage')
WHERE r.role_key IN ('admin','super_admin','hr_manager');
