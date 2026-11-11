-- Additive HRM reporting and payroll-settings permission grants.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.attendance.report','hrm','attendance_report','View role- and branch-scoped attendance summaries'),
 ('hrm.attendance.export','hrm','attendance_export','Export scoped staff attendance summary'),
 ('hrm.payroll.rules.manage','hrm','payroll_rules_manage','Update HR payroll calculation rules');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p
 ON p.permission_key IN ('hrm.attendance.report','hrm.attendance.export','hrm.payroll.rules.manage')
WHERE r.role_key IN ('admin','super_admin','hr_manager');
