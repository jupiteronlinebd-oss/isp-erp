-- Branch/POP ownership for finance accounts and immutable ledger rows.
-- Legacy finance accounts remain Head Office (NULL owner) until explicitly mapped.
ALTER TABLE finance_accounts ADD COLUMN branch_id INTEGER REFERENCES branches(id);
ALTER TABLE finance_accounts ADD COLUMN pop_id INTEGER REFERENCES pops(id);
ALTER TABLE finance_ledger_entries ADD COLUMN branch_id INTEGER REFERENCES branches(id);
ALTER TABLE finance_ledger_entries ADD COLUMN pop_id INTEGER REFERENCES pops(id);
ALTER TABLE payment_transfer_requests ADD COLUMN from_account_id INTEGER REFERENCES finance_accounts(id);
ALTER TABLE payment_transfer_requests ADD COLUMN to_account_id INTEGER REFERENCES finance_accounts(id);
ALTER TABLE payment_transfer_requests ADD COLUMN from_branch_id INTEGER REFERENCES branches(id);
ALTER TABLE payment_transfer_requests ADD COLUMN from_pop_id INTEGER REFERENCES pops(id);
ALTER TABLE payment_transfer_requests ADD COLUMN to_branch_id INTEGER REFERENCES branches(id);
ALTER TABLE payment_transfer_requests ADD COLUMN to_pop_id INTEGER REFERENCES pops(id);
CREATE INDEX IF NOT EXISTS idx_finance_accounts_owner ON finance_accounts(branch_id,pop_id,status);
CREATE INDEX IF NOT EXISTS idx_finance_ledger_owner_time ON finance_ledger_entries(branch_id,pop_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfer_branch_status ON payment_transfer_requests(from_branch_id,to_branch_id,status,created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_finance_account_pop_branch_insert
BEFORE INSERT ON finance_accounts
WHEN NEW.pop_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM pops WHERE id=NEW.pop_id AND branch_id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'Finance account POP must belong to its branch'); END;
CREATE TRIGGER IF NOT EXISTS trg_finance_account_pop_branch_update
BEFORE UPDATE OF pop_id,branch_id ON finance_accounts
WHEN NEW.pop_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM pops WHERE id=NEW.pop_id AND branch_id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'Finance account POP must belong to its branch'); END;

CREATE TRIGGER IF NOT EXISTS trg_finance_ledger_owner_matches_account
BEFORE INSERT ON finance_ledger_entries
WHEN (NEW.branch_id IS NOT NULL AND (SELECT branch_id FROM finance_accounts WHERE id=NEW.account_id) IS NOT NEW.branch_id)
 OR (NEW.pop_id IS NOT NULL AND (SELECT pop_id FROM finance_accounts WHERE id=NEW.account_id) IS NOT NEW.pop_id)
BEGIN SELECT RAISE(ABORT,'Ledger ownership must match finance account ownership'); END;

-- Existing payment/transfer posting code may omit ownership columns; derive them from the owning account.
CREATE TRIGGER IF NOT EXISTS trg_finance_ledger_inherit_account_owner
AFTER INSERT ON finance_ledger_entries
WHEN NEW.branch_id IS NULL AND NEW.pop_id IS NULL
BEGIN
 UPDATE finance_ledger_entries
 SET branch_id=(SELECT branch_id FROM finance_accounts WHERE id=NEW.account_id),
     pop_id=(SELECT pop_id FROM finance_accounts WHERE id=NEW.account_id)
 WHERE id=NEW.id;
END;

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('payments.branch_accounts.manage','payments','branch_accounts_manage','Manage branch and POP finance accounts'),
 ('payments.branch_ledger.view','payments','branch_ledger_view','View finance ledger within assigned branch and POP scopes');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key IN ('payments.branch_accounts.manage','payments.branch_ledger.view')
WHERE r.role_key IN ('admin','super_admin','manager','accounts');
