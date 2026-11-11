-- HRM Events and Holidays; company-wide or specific Branch, without altering payroll history.
CREATE TABLE IF NOT EXISTS hrm_calendar_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 2 AND 160),
 event_type TEXT NOT NULL CHECK(event_type IN ('holiday','company_event','training','notice')),
 start_date TEXT NOT NULL,
 end_date TEXT NOT NULL,
 branch_id INTEGER REFERENCES branches(id),
 paid_holiday INTEGER NOT NULL DEFAULT 0 CHECK(paid_holiday IN (0,1)),
 description TEXT,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 CHECK(end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_hrm_calendar_range ON hrm_calendar_events(is_active,start_date,end_date);
CREATE INDEX IF NOT EXISTS idx_hrm_calendar_branch ON hrm_calendar_events(branch_id,start_date);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.calendar.view','hrm','calendar_view','View company and assigned Branch holiday/event calendar'),
 ('hrm.calendar.manage','hrm','calendar_manage','Create, edit and deactivate HR holiday/event records');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('hrm.calendar.view','hrm.calendar.manage')
WHERE r.role_key IN ('admin','super_admin','hr_manager');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='hrm.calendar.view'
WHERE r.role_key IN ('staff','manager','accounts','billing_staff','support_staff','network_engineer','viewer');
