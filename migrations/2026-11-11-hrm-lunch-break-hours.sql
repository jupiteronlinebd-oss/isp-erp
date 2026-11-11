-- HRM lunch/break accounting and private mobile selfie evidence: additive only.
-- Existing employee attendance, source events and approved payroll remain intact.
ALTER TABLE employee_attendance ADD COLUMN gross_hours REAL NOT NULL DEFAULT 0;
ALTER TABLE employee_attendance ADD COLUMN break_minutes REAL NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_hrm_source_event_punch ON hrm_attendance_events(staff_id,occurred_at,punch_type,processing_status);
