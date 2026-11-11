-- Staff HR profile permissions only; authentication roles and salaries stay unchanged.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.view','hrm','staff_view','Read staff directory inside permitted branch scopes'),
 ('hrm.staff.manage','hrm','staff_manage','Update staff contact, department and hire date'),
 ('hrm.staff.salary.view','hrm','salary_view','View salary values for authorized HR staff'),
 ('hrm.staff.salary.manage','hrm','salary_manage','Manage salary for eligible staff with audit');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN
 ('hrm.staff.view','hrm.staff.manage','hrm.staff.salary.view','hrm.staff.salary.manage')
WHERE r.role_key IN ('admin','super_admin','hr_manager');
