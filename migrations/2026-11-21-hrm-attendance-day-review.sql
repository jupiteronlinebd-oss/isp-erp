-- HR decisions for missing/unverified attendance remain separate from source punches.
-- Never rewrite employee_attendance, payroll, or device/GPS event evidence.
CREATE TABLE IF NOT EXISTS hrm_attendance_day_reviews (
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 work_date TEXT NOT NULL CHECK(length(work_date)=10),
 decision TEXT NOT NULL CHECK(decision IN ('present','absent')),
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 500),
 reviewed_by INTEGER NOT NULL REFERENCES staff(id),
 reviewed_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(staff_id,work_date)
);
CREATE INDEX IF NOT EXISTS idx_hrm_attendance_reviews_date ON hrm_attendance_day_reviews(work_date,staff_id);
