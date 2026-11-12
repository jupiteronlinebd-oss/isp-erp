-- Additive, independently revocable HRM access scopes.
-- A staff member never gains other employees' data by receiving self-service access.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.weekly_off.self','hrm','weekly_off_self','View only the signed-in employee weekly-off roster'),
 ('hrm.attendance.tracking.view','hrm','attendance_tracking_team','View authorized Branch/POP employee attendance-based tracking');
-- Existing staff who already have permission to clock in/out may view their own weekly off.
-- Admins can remove this independently through Staff & Permissions.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT rp.role_id, self.id, 1
FROM role_permissions rp
JOIN permissions own ON own.id=rp.permission_id AND own.permission_key='hrm.attendance.self'
JOIN permissions self ON self.permission_key='hrm.weekly_off.self'
WHERE rp.allowed=1;
-- Team tracking is not a normal staff self-service permission.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE p.permission_key='hrm.attendance.tracking.view'
  AND r.role_key IN ('admin','super_admin','hr_manager');
