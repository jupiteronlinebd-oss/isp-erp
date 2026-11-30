-- Older attendance, salary, approvals and payment records are untouched.
ALTER TABLE hrm_payroll_rules ADD COLUMN calculation_policy_json TEXT;
CREATE TABLE IF NOT EXISTS hrm_salary_advances (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 recovery_month TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
 external_reference TEXT NOT NULL COLLATE NOCASE UNIQUE,
 paid_date TEXT NOT NULL,
 recorded_by INTEGER NOT NULL REFERENCES staff(id),
 recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_salary_advance_month ON hrm_salary_advances(staff_id,recovery_month,id);
CREATE TABLE IF NOT EXISTS hrm_payroll_calculations (
 payroll_id INTEGER PRIMARY KEY REFERENCES payroll(id),
 absent_deduction REAL NOT NULL CHECK(absent_deduction >= 0),
 late_deduction REAL NOT NULL CHECK(late_deduction >= 0),
 advance_deduction REAL NOT NULL CHECK(advance_deduction >= 0),
 inputs_json TEXT NOT NULL
);
