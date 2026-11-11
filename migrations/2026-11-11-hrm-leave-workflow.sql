-- HRM leave approvals and configurable annual entitlements. Additive, no historical changes.
CREATE TABLE IF NOT EXISTS hrm_leave_policies (
  leave_type TEXT PRIMARY KEY CHECK(leave_type IN ('annual','casual','sick','unpaid','other')),
  annual_days REAL CHECK(annual_days IS NULL OR (annual_days >= 0 AND annual_days <= 366)),
  is_paid INTEGER NOT NULL DEFAULT 1 CHECK(is_paid IN (0,1)),
  updated_by INTEGER REFERENCES staff(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO hrm_leave_policies(leave_type,annual_days,is_paid) VALUES
 ('annual',NULL,1),('casual',NULL,1),('sick',NULL,1),
 ('unpaid',NULL,0),('other',NULL,1);
CREATE INDEX IF NOT EXISTS idx_leave_requests_staff_status_dates ON leave_requests(staff_id,status,start_date,end_date);
CREATE INDEX IF NOT EXISTS idx_leave_requests_dates_status ON leave_requests(start_date,end_date,status);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.leave.self','hrm','leave_self','Submit, view and cancel own leave requests'),
 ('hrm.leave.manage','hrm','leave_manage','Review staff leave, approve or reject requests, and manage entitlements');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('hrm.leave.self','hrm.leave.manage')
 WHERE r.role_key IN ('admin','super_admin','hr_manager');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='hrm.leave.self'
 WHERE r.role_key IN ('manager','accounts','billing_staff','support_staff','network_engineer','viewer');
