-- Finance ledger and dual-control archive requests. Existing operational records are retained.
CREATE TABLE IF NOT EXISTS finance_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  account_type TEXT NOT NULL DEFAULT 'cash' CHECK(account_type IN ('cash','bank','mobile_wallet','other')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS finance_ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES finance_accounts(id),
  direction TEXT NOT NULL CHECK(direction IN ('in','out')),
  amount REAL NOT NULL CHECK(amount>0),
  currency TEXT NOT NULL DEFAULT 'BDT',
  entry_type TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  description TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(reference_type,reference_id,direction)
);
CREATE INDEX IF NOT EXISTS idx_finance_ledger_account_time ON finance_ledger_entries(account_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_ledger_reference ON finance_ledger_entries(reference_type,reference_id);

CREATE TABLE IF NOT EXISTS record_deletion_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('customer','invoice')),
  entity_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  requested_by INTEGER NOT NULL REFERENCES staff(id),
  reviewed_by INTEGER REFERENCES staff(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(reviewed_by IS NULL OR reviewed_by<>requested_by)
);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_status ON record_deletion_requests(status,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deletion_pending_unique ON record_deletion_requests(entity_type,entity_id) WHERE status='pending';

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('payments.accounts.manage','payments','accounts_manage','Create and manage finance accounts'),
 ('payments.ledger.view','payments','ledger_view','View finance ledger and balances'),
 ('records.delete.request','records','delete_request','Request customer or invoice archive'),
 ('records.delete.approve','records','delete_approve','Approve or reject archive requests');

INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON
 (r.role_key='accounts' AND p.permission_key IN ('payments.ledger.view')) OR
 (r.role_key='manager' AND p.permission_key IN ('records.delete.approve','records.delete.request','payments.ledger.view')) OR
 (r.role_key='billing_staff' AND p.permission_key IN ('records.delete.request'));

ALTER TABLE customers ADD COLUMN archived_at TEXT;
ALTER TABLE invoices ADD COLUMN archived_at TEXT;

CREATE TRIGGER IF NOT EXISTS trg_payment_transfer_no_self_completion
BEFORE UPDATE OF status, approved_by ON payment_transfer_requests
WHEN NEW.status='completed' AND NEW.approved_by IS NOT NULL AND NEW.approved_by=NEW.requested_by
BEGIN SELECT RAISE(ABORT,'Requester cannot complete their own transfer'); END;

CREATE TRIGGER IF NOT EXISTS trg_finance_ledger_no_negative_balance
BEFORE INSERT ON finance_ledger_entries
WHEN NEW.direction='out' AND NEW.amount > (
  SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0)
  FROM finance_ledger_entries WHERE account_id=NEW.account_id
) + 0.00001
BEGIN
  SELECT RAISE(ABORT,'Insufficient finance account balance');
END;
