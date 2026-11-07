CREATE TABLE IF NOT EXISTS customer_portal_auth (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  iterations INTEGER NOT NULL DEFAULT 100000,
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0,1)),
  password_changed_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_portal_auth_enabled
  ON customer_portal_auth(is_enabled, customer_id);

INSERT OR IGNORE INTO permissions (permission_key,module,action,description)
VALUES ('customers.portal.manage','customers','portal_manage','Create, reset and disable customer portal credentials');
INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p
  ON p.permission_key='customers.portal.manage'
WHERE r.role_key IN ('admin','super_admin');
