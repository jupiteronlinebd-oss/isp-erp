-- Browser kiosk binding is an opt-in extension of the existing device registry.
-- Employee allow-list is the existing hrm_device_employee_mappings table;
-- no new employee, attendance or payroll ledger is created.
CREATE TABLE IF NOT EXISTS hrm_shared_browser_kiosks (
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 device_id INTEGER NOT NULL REFERENCES hrm_attendance_devices(id) ON DELETE RESTRICT,
 token_digest TEXT NOT NULL UNIQUE CHECK(length(token_digest)=64 AND token_digest NOT GLOB '*[^0-9a-f]*'),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>0),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 updated_by INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms>0),
 PRIMARY KEY(tenant_id,device_id)
);
