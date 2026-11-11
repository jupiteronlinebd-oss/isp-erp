-- HR Payroll disbursement evidence. Approval is required before any payment record.
CREATE TABLE IF NOT EXISTS hrm_payroll_disbursements (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 payroll_id INTEGER NOT NULL UNIQUE REFERENCES payroll(id),
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 amount REAL NOT NULL CHECK(amount>=0 AND amount<=1000000000),
 payment_method TEXT NOT NULL CHECK(payment_method IN ('bank_transfer','cash','bkash','nagad','cheque','other')),
 payment_reference TEXT NOT NULL,
 payment_date TEXT NOT NULL,
 note TEXT,
 recorded_by INTEGER NOT NULL REFERENCES staff(id),
 recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(payment_method,payment_reference)
);
CREATE INDEX IF NOT EXISTS idx_hrm_payroll_paid_date ON hrm_payroll_disbursements(payment_date DESC);
CREATE INDEX IF NOT EXISTS idx_hrm_payroll_staff_history ON hrm_payroll_disbursements(staff_id,payment_date DESC);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.payroll.payment.view','hrm','payroll_payment_view','View authorized staff payroll disbursement evidence'),
 ('hrm.payroll.payment.record','hrm','payroll_payment_record','Record externally settled salary payment after approval'),
 ('hrm.payroll.payslip.self','hrm','payroll_payslip_self','View own approved or paid payslips');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
 WHERE r.role_key IN ('admin','super_admin') AND p.permission_key IN ('hrm.payroll.payment.view','hrm.payroll.payment.record','hrm.payroll.payslip.self');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
 WHERE r.role_key IN ('hr_manager') AND p.permission_key IN ('hrm.payroll.payment.view','hrm.payroll.payslip.self');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
 WHERE r.role_key IN ('staff','manager','accounts','billing_staff','support_staff','network_engineer','viewer') AND p.permission_key='hrm.payroll.payslip.self';
