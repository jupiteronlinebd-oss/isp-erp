-- Additive RBAC and payment-approval foundation.
-- Existing staff, customers, invoices and payments are preserved.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role_key TEXT NOT NULL UNIQUE,
  role_name TEXT NOT NULL,
  description TEXT,
  is_system INTEGER NOT NULL DEFAULT 1 CHECK (is_system IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  permission_key TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  allowed INTEGER NOT NULL DEFAULT 1 CHECK (allowed IN (0,1)),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS staff_role_assignments (
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  assigned_by INTEGER REFERENCES staff(id),
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (staff_id, role_id)
);

CREATE TABLE IF NOT EXISTS payment_transfer_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_number TEXT NOT NULL UNIQUE,
  from_account TEXT NOT NULL,
  to_account TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'BDT',
  reference TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled','completed')),
  requested_by INTEGER NOT NULL REFERENCES staff(id),
  approved_by INTEGER REFERENCES staff(id),
  approved_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE INDEX IF NOT EXISTS idx_payment_transfer_status
  ON payment_transfer_requests(status, created_at DESC);

CREATE TABLE IF NOT EXISTS erp_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_staff_id INTEGER REFERENCES staff(id),
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_erp_audit_actor_time
  ON erp_audit_logs(actor_staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_erp_audit_entity
  ON erp_audit_logs(entity_type, entity_id, created_at DESC);

INSERT OR IGNORE INTO roles (role_key, role_name, description) VALUES
  ('super_admin','Super Admin','Full system access; protected system role'),
  ('admin','Admin','Administrative access according to assigned permissions'),
  ('manager','Manager','Operations and designated approvals'),
  ('accounts','Accounts','Billing, payment entry and financial reports'),
  ('billing_staff','Billing Staff','Customer billing and invoice operations'),
  ('support_staff','Support Staff','Customer lookup and support operations'),
  ('network_engineer','Network Engineer','Network, MikroTik and OLT operations'),
  ('hr_manager','HR Manager','HR and attendance operations'),
  ('viewer','Viewer','Read-only access');

INSERT OR IGNORE INTO permissions (permission_key,module,action,description) VALUES
  ('customers.view','customers','view','View customer records'),
  ('customers.create','customers','create','Create customer records'),
  ('customers.update','customers','update','Update customer records'),
  ('customers.delete','customers','delete','Delete or archive customer records'),
  ('customers.export','customers','export','Export customer records'),
  ('billing.view','billing','view','View invoices and billing'),
  ('billing.create_invoice','billing','create_invoice','Create invoices'),
  ('billing.update_invoice','billing','update_invoice','Update invoices'),
  ('billing.delete_invoice','billing','delete_invoice','Cancel or delete invoices'),
  ('payments.view','payments','view','View payment records'),
  ('payments.create','payments','create','Record a payment'),
  ('payments.transfer.request','payments','transfer_request','Request a payment transfer'),
  ('payments.transfer.approve','payments','transfer_approve','Approve or reject payment transfers'),
  ('payments.approve','payments','approve','Approve payment entries'),
  ('payments.refund','payments','refund','Issue or approve refunds'),
  ('staff.view','staff','view','View staff records'),
  ('staff.manage','staff','manage','Create and update staff'),
  ('roles.manage','security','roles_manage','Assign roles and permissions'),
  ('audit.view','security','audit_view','View audit logs'),
  ('network.view','network','view','View network devices and topology'),
  ('network.manage','network','manage','Manage network devices'),
  ('olt.manage','olt','manage','Manage OLT and ONU records'),
  ('hrm.manage','hrm','manage','Manage HR and attendance');

-- Preserve the existing administrator role as an initial role assignment.
INSERT OR IGNORE INTO staff_role_assignments (staff_id, role_id)
SELECT s.id, r.id FROM staff s JOIN roles r ON r.role_key='admin'
WHERE lower(s.role)='admin';

-- Admin and Super Admin receive all defined permissions by default.
INSERT OR IGNORE INTO role_permissions (role_id, permission_id, allowed)
SELECT r.id, p.id, 1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin');

-- Safe defaults: operational roles receive only their narrow read/entry permissions.
INSERT OR IGNORE INTO role_permissions (role_id, permission_id, allowed)
SELECT r.id, p.id, 1 FROM roles r JOIN permissions p ON
  (r.role_key='manager' AND p.permission_key IN
    ('customers.view','customers.create','customers.update','billing.view','billing.create_invoice','billing.update_invoice','payments.view','payments.transfer.approve','payments.approve','network.view','staff.view','audit.view'))
  OR (r.role_key='accounts' AND p.permission_key IN
    ('customers.view','billing.view','billing.create_invoice','billing.update_invoice','payments.view','payments.create','payments.transfer.request'))
  OR (r.role_key='billing_staff' AND p.permission_key IN
    ('customers.view','customers.create','customers.update','billing.view','billing.create_invoice','payments.view','payments.create'))
  OR (r.role_key='support_staff' AND p.permission_key IN
    ('customers.view','billing.view','payments.view'))
  OR (r.role_key='network_engineer' AND p.permission_key IN
    ('customers.view','network.view','network.manage','olt.manage'))
  OR (r.role_key='hr_manager' AND p.permission_key IN
    ('staff.view','hrm.manage'))
  OR (r.role_key='viewer' AND p.permission_key IN
    ('customers.view','billing.view','payments.view','network.view','staff.view'));

-- Database-level guard: a payment transfer requester cannot approve their own request.
CREATE TRIGGER IF NOT EXISTS trg_payment_transfer_no_self_approval
BEFORE UPDATE OF status, approved_by ON payment_transfer_requests
WHEN NEW.status IN ('approved','rejected')
 AND NEW.approved_by IS NOT NULL
 AND NEW.approved_by = NEW.requested_by
BEGIN
  SELECT RAISE(ABORT, 'Requester cannot approve or reject their own transfer request');
END;

-- Dashboard access for operational roles.
INSERT OR IGNORE INTO permissions (permission_key,module,action,description)
VALUES ('dashboard.view','dashboard','view','View the operational dashboard');
INSERT OR IGNORE INTO role_permissions (role_id, permission_id, allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='dashboard.view'
WHERE r.role_key IN ('manager','accounts','billing_staff','support_staff','network_engineer','hr_manager','viewer');

-- Enforce payment separation of duties even if an API path is accidentally bypassed.
CREATE TRIGGER IF NOT EXISTS trg_payment_no_self_approval
BEFORE UPDATE OF payment_status, approved_by ON payments
WHEN NEW.payment_status IN ('completed','rejected')
 AND NEW.approved_by IS NOT NULL
 AND NEW.approved_by = NEW.received_by
BEGIN
  SELECT RAISE(ABORT, 'Payment receiver cannot approve or reject their own payment');
END;

-- Do not allow approvals to push an invoice beyond its amount, including concurrent approvals.
CREATE TRIGGER IF NOT EXISTS trg_payment_approval_not_over_invoice
BEFORE UPDATE OF payment_status ON payments
WHEN NEW.payment_status='completed'
 AND OLD.payment_status<>'completed'
 AND (
   COALESCE((SELECT SUM(amount) FROM payments
     WHERE invoice_id=NEW.invoice_id AND payment_status='completed' AND id<>NEW.id),0)
   + NEW.amount
 ) > COALESCE((SELECT amount FROM invoices WHERE id=NEW.invoice_id),0) + 0.00001
BEGIN
  SELECT RAISE(ABORT, 'Approved payments cannot exceed invoice amount');
END;
