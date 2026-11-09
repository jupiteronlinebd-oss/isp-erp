-- Automated backup controls and immutable execution history.
-- Fail closed: schedules default disabled until full backup and isolated restore certification.
-- Storage binding and encryption key alone do not authorize execution.
CREATE TABLE IF NOT EXISTS erp_backup_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  daily_enabled INTEGER NOT NULL DEFAULT 0 CHECK (daily_enabled IN (0,1)),
  weekly_enabled INTEGER NOT NULL DEFAULT 0 CHECK (weekly_enabled IN (0,1)),
  monthly_enabled INTEGER NOT NULL DEFAULT 0 CHECK (monthly_enabled IN (0,1)),
  recipient_email TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  daily_hour INTEGER NOT NULL DEFAULT 2 CHECK (daily_hour BETWEEN 0 AND 23),
  daily_minute INTEGER NOT NULL DEFAULT 0 CHECK (daily_minute BETWEEN 0 AND 59),
  weekly_day INTEGER NOT NULL DEFAULT 5 CHECK (weekly_day BETWEEN 0 AND 6),
  monthly_day INTEGER NOT NULL DEFAULT 1 CHECK (monthly_day BETWEEN 1 AND 28),
  retention_daily_days INTEGER NOT NULL DEFAULT 30 CHECK (retention_daily_days BETWEEN 7 AND 365),
  retention_weekly_weeks INTEGER NOT NULL DEFAULT 12 CHECK (retention_weekly_weeks BETWEEN 4 AND 104),
  retention_monthly_months INTEGER NOT NULL DEFAULT 24 CHECK (retention_monthly_months BETWEEN 6 AND 120),
  updated_by INTEGER REFERENCES staff(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO erp_backup_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS erp_backup_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  backup_type TEXT NOT NULL CHECK (backup_type IN ('daily','weekly','monthly','manual')),
  status TEXT NOT NULL CHECK (status IN ('queued','running','success','failed')),
  storage_key TEXT,
  manifest_json TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  table_count INTEGER NOT NULL DEFAULT 0 CHECK (table_count >= 0),
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  error_code TEXT,
  error_message TEXT,
  triggered_by INTEGER REFERENCES staff(id)
);
CREATE INDEX IF NOT EXISTS idx_erp_backup_runs_created ON erp_backup_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_erp_backup_runs_status ON erp_backup_runs(status,started_at DESC);

CREATE TABLE IF NOT EXISTS erp_backup_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_staff_id INTEGER REFERENCES staff(id),
  action TEXT NOT NULL CHECK (action IN ('settings_updated','manual_backup_requested','restore_requested','backup_deleted')),
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_erp_backup_audit_created ON erp_backup_audit(created_at DESC);

INSERT OR IGNORE INTO permissions (permission_key,module,action,description) VALUES
  ('backup.view','backup','view','View ERP backup schedules and run history'),
  ('backup.manage','backup','manage','Manage backup settings and request manual backups'),
  ('backup.restore','backup','restore','Restore ERP data from a verified backup');
INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('backup.view','backup.manage','backup.restore')
WHERE r.role_key IN ('admin','super_admin');
