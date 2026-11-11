-- Staff self-service role for accounts created with the built-in 'staff' role and no assigned RBAC role.
-- Does not override explicit role permissions, exclusions or account disabled state.
INSERT OR IGNORE INTO roles(role_key,role_name,description,is_system)
 VALUES('staff','Staff Employee','Own attendance, own leave requests, basic HR workspace',1);
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
 WHERE r.role_key='staff' AND p.permission_key IN ('hrm.view','hrm.attendance.self','hrm.leave.self');
INSERT OR IGNORE INTO staff_role_assignments(staff_id,role_id,assigned_by)
 SELECT s.id,r.id,NULL FROM staff s JOIN roles r ON r.role_key='staff'
 WHERE s.role='staff' AND s.is_active=1 AND NOT EXISTS(SELECT 1 FROM staff_role_assignments a WHERE a.staff_id=s.id);
