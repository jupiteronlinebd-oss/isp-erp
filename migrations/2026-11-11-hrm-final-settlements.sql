-- Final settlement adjustments linked to each real employee exit (not a second regular payroll payment).
CREATE TABLE IF NOT EXISTS hrm_final_settlements (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 exit_event_id INTEGER NOT NULL UNIQUE REFERENCES hrm_staff_lifecycle_events(id),
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 leave_encashment REAL NOT NULL DEFAULT 0 CHECK(leave_encashment>=0 AND leave_encashment<=1000000000),
 severance_pay REAL NOT NULL DEFAULT 0 CHECK(severance_pay>=0 AND severance_pay<=1000000000),
 other_additions REAL NOT NULL DEFAULT 0 CHECK(other_additions>=0 AND other_additions<=1000000000),
 deductions REAL NOT NULL DEFAULT 0 CHECK(deductions>=0 AND deductions<=1000000000),
 net_amount REAL NOT NULL CHECK(net_amount>=0 AND net_amount<=1000000000),
 notes TEXT,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','paid')),
 prepared_by INTEGER NOT NULL REFERENCES staff(id),
 prepared_at TEXT NOT NULL DEFAULT (datetime('now')),
 approved_by INTEGER REFERENCES staff(id),
 approved_at TEXT,
 payment_method TEXT,
 payment_reference TEXT,
 payment_date TEXT,
 paid_by INTEGER REFERENCES staff(id),
 paid_at TEXT,
 UNIQUE(payment_method,payment_reference)
);
CREATE INDEX IF NOT EXISTS idx_hrm_exit_settlement_staff ON hrm_final_settlements(staff_id,id DESC);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.settlement.view','hrm','settlement_view','View final settlement adjustments for authorized former staff'),
 ('hrm.settlement.prepare','hrm','settlement_prepare','Prepare non-payroll adjustments for terminated/resigned staff'),
 ('hrm.settlement.approve','hrm','settlement_approve','Independently approve a prepared final settlement'),
 ('hrm.settlement.record','hrm','settlement_record','Record verified external final settlement disbursement');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p WHERE r.role_key IN ('admin','super_admin')
 AND p.permission_key IN ('hrm.settlement.view','hrm.settlement.prepare','hrm.settlement.approve','hrm.settlement.record');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p WHERE r.role_key='hr_manager'
 AND p.permission_key IN ('hrm.settlement.view','hrm.settlement.prepare');
