-- Customer support RBAC foundation. Additive only; existing tickets are preserved.
INSERT OR IGNORE INTO permissions (permission_key,module,action,description) VALUES
  ('support.view','support','view','View support tickets and customer contact details'),
  ('support.create','support','create','Create support tickets'),
  ('support.assign','support','assign','Assign tickets to staff members'),
  ('support.update','support','update','Update ticket status and priority'),
  ('support.settings.manage','support','settings_manage','Manage customer portal and support configuration');

INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('support.view','support.create','support.assign','support.update')
WHERE r.role_key IN ('manager','support_staff');

INSERT OR IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('support.view','support.create')
WHERE r.role_key IN ('billing_staff');

CREATE TABLE IF NOT EXISTS support_ticket_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  actor_staff_id INTEGER REFERENCES staff(id),
  action TEXT NOT NULL CHECK (action IN ('created','assigned','status_changed','priority_changed')),
  before_value TEXT,
  after_value TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_ticket_audit_ticket
  ON support_ticket_audit(ticket_id,created_at DESC);
