-- Additive HRM lifecycle archive. Never deletes staff, payroll or attendance rows.
CREATE TABLE IF NOT EXISTS hrm_employment_periods (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 start_date TEXT NOT NULL,
 end_date TEXT,
 end_type TEXT CHECK(end_type IN ('resigned','terminated')),
 exit_reason TEXT,
 start_salary REAL,
 end_salary REAL,
 started_by INTEGER REFERENCES staff(id),
 ended_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 CHECK(end_date IS NULL OR end_date >= start_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hrm_employment_open
 ON hrm_employment_periods(staff_id) WHERE end_date IS NULL;
CREATE INDEX IF NOT EXISTS idx_hrm_employment_staff_history
 ON hrm_employment_periods(staff_id,start_date DESC);
CREATE TABLE IF NOT EXISTS hrm_staff_lifecycle_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 action TEXT NOT NULL CHECK(action IN ('resign','terminate','suspend','resume','rejoin')),
 effective_date TEXT NOT NULL,
 reason TEXT NOT NULL,
 previous_status TEXT NOT NULL,
 new_status TEXT NOT NULL,
 actor_staff_id INTEGER NOT NULL REFERENCES staff(id),
 salary_before REAL,
 salary_after REAL,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hrm_lifecycle_history
 ON hrm_staff_lifecycle_events(staff_id,id DESC);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.staff.lifecycle.view','hrm','lifecycle_view','Read authorized staff exit, suspension and rejoining history'),
 ('hrm.staff.lifecycle.manage','hrm','lifecycle_manage','Suspend, resume, resign or terminate authorized non-admin staff'),
 ('hrm.staff.lifecycle.rehire','hrm','lifecycle_rehire','Rejoin prior staff with former account access and controlled salary settings');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN
 ('hrm.staff.lifecycle.view','hrm.staff.lifecycle.manage')
 WHERE r.role_key IN ('admin','super_admin','hr_manager');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
 SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='hrm.staff.lifecycle.rehire'
 WHERE r.role_key IN ('admin','super_admin');
