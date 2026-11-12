-- ISP staff weekly-off scheduling and approved compensatory leave.
-- Additive only: existing attendance, salary, approved payroll and audit history remain unchanged.
-- weekday follows JavaScript Date.getUTCDay(): Sunday=0 .. Saturday=6.
CREATE TABLE IF NOT EXISTS hrm_weekly_off_roster (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 weekday INTEGER NOT NULL CHECK(weekday BETWEEN 0 AND 6),
 effective_from TEXT NOT NULL CHECK(length(effective_from)=10),
 created_by INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(staff_id,effective_from)
);
CREATE INDEX IF NOT EXISTS idx_hrm_weekly_roster_staff_date ON hrm_weekly_off_roster(staff_id,effective_from DESC);

CREATE TABLE IF NOT EXISTS hrm_comp_off_credits (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 staff_id INTEGER NOT NULL REFERENCES staff(id),
 work_date TEXT NOT NULL CHECK(length(work_date)=10),
 status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('approved','reversed')),
 approved_by INTEGER NOT NULL REFERENCES staff(id),
 approved_at TEXT NOT NULL DEFAULT (datetime('now')),
 reversed_by INTEGER REFERENCES staff(id),
 reversed_at TEXT,
 reason TEXT,
 UNIQUE(staff_id,work_date)
);
CREATE INDEX IF NOT EXISTS idx_hrm_comp_off_staff ON hrm_comp_off_credits(staff_id,status,work_date);

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('hrm.weekly_off.view','hrm','weekly_off_view','View authorized staff weekly-off roster and compensatory leave'),
 ('hrm.weekly_off.manage','hrm','weekly_off_manage','Manage staff weekly-off roster and approve compensatory leave credits');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p
ON p.permission_key IN ('hrm.weekly_off.view','hrm.weekly_off.manage')
WHERE r.role_key IN ('admin','super_admin','hr_manager');
