CREATE TABLE IF NOT EXISTS btrc_upstream_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operator_type TEXT NOT NULL,
  operator_name TEXT NOT NULL,
  bandwidth_allocation REAL NOT NULL DEFAULT 0,
  unit_price REAL NOT NULL DEFAULT 0,
  bw_distribution_point TEXT NOT NULL DEFAULT 'NOC',
  activation_date TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  buying_price REAL NOT NULL DEFAULT 0,
  report_month TEXT NOT NULL,
  source_file TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (length(report_month)=7),
  CHECK (date(activation_date) IS NOT NULL),
  CHECK (date(from_date) IS NOT NULL),
  CHECK (date(to_date) IS NOT NULL),
  CHECK (date(to_date)>=date(from_date)),
  CHECK (bandwidth_allocation>=0 AND unit_price>=0 AND buying_price>=0)
);
CREATE INDEX IF NOT EXISTS idx_btrc_upstream_month ON btrc_upstream_records(report_month, operator_name);
CREATE INDEX IF NOT EXISTS idx_btrc_upstream_dates ON btrc_upstream_records(from_date,to_date);
INSERT OR IGNORE INTO permissions (permission_key,module,action,description) VALUES
 ('btrc.upstream.view','btrc','upstream_view','View BTRC monthly upstream report'),
 ('btrc.upstream.manage','btrc','upstream_manage','Add, import and manage BTRC upstream records'),
 ('btrc.upstream.export','btrc','upstream_export','Export BTRC upstream report');
INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin') AND p.permission_key IN ('btrc.upstream.view','btrc.upstream.manage','btrc.upstream.export');
