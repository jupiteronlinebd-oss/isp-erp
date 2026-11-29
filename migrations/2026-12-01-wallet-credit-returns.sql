ALTER TABLE reseller_wallets ADD COLUMN credit_expires_ms INTEGER CHECK(credit_expires_ms IS NULL OR credit_expires_ms>0);

CREATE TABLE IF NOT EXISTS reseller_wallet_clawbacks (
  id INTEGER PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  wallet_id INTEGER NOT NULL REFERENCES reseller_wallets(id),
  reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 72),
  amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor>0),
  account_id INTEGER NOT NULL REFERENCES finance_accounts(id),
  actor_id INTEGER NOT NULL REFERENCES staff(id),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id,reference)
);
CREATE TRIGGER IF NOT EXISTS wallet_clawback_post AFTER INSERT ON reseller_wallet_clawbacks
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM reseller_wallets w JOIN reseller_wallet_installation i ON i.tenant_id=w.tenant_id
    WHERE w.tenant_id=NEW.tenant_id AND w.id=NEW.wallet_id AND w.enabled=1 AND
      NEW.amount_minor<=(SELECT coalesce(sum(delta_minor),0) FROM reseller_wallet_entries WHERE wallet_id=w.id)
  ) THEN RAISE(ABORT,'insufficient unused balance') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM finance_accounts a WHERE a.id=NEW.account_id AND a.branch_id IS NULL AND a.pop_id IS NULL AND a.status='active'
  ) THEN RAISE(ABORT,'inactive head office account') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM staff s WHERE s.id=NEW.actor_id AND s.is_active=1 AND s.role IN ('admin','super_admin')
      AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=s.id)
  ) THEN RAISE(ABORT,'head office administrator required') END;
  INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,tenant_minor,actor_id)
    VALUES(NEW.wallet_id,'clawback:'||NEW.id,'charge',-NEW.amount_minor,NEW.amount_minor,NEW.actor_id);
  INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by)
    VALUES(NEW.account_id,'in',NEW.amount_minor/100.0,'BDT','BALANCE_CLAWBACK','wallet_clawback',CAST(NEW.id AS TEXT),NEW.reason,NEW.actor_id);
END;
CREATE TRIGGER IF NOT EXISTS wallet_clawback_no_update BEFORE UPDATE ON reseller_wallet_clawbacks
BEGIN SELECT RAISE(ABORT,'immutable balance clawback'); END;
CREATE TRIGGER IF NOT EXISTS wallet_clawback_no_delete BEFORE DELETE ON reseller_wallet_clawbacks
BEGIN SELECT RAISE(ABORT,'immutable balance clawback'); END;
CREATE TRIGGER IF NOT EXISTS wallet_clawback_debit_no_update BEFORE UPDATE ON reseller_wallet_entries WHEN OLD.ref GLOB 'clawback:*'
BEGIN SELECT RAISE(ABORT,'immutable balance clawback'); END;
CREATE TRIGGER IF NOT EXISTS wallet_clawback_debit_no_delete BEFORE DELETE ON reseller_wallet_entries WHEN OLD.ref GLOB 'clawback:*'
BEGIN SELECT RAISE(ABORT,'immutable balance clawback'); END;
CREATE TRIGGER IF NOT EXISTS wallet_clawback_credit_no_delete BEFORE DELETE ON finance_ledger_entries WHEN OLD.reference_type='wallet_clawback'
BEGIN SELECT RAISE(ABORT,'immutable balance clawback'); END;
-- Legacy ownership inheritance performs a no-op null-to-null ownership update after insert.
CREATE TRIGGER IF NOT EXISTS wallet_clawback_credit_no_update BEFORE UPDATE ON finance_ledger_entries
WHEN OLD.reference_type='wallet_clawback' AND (
  NEW.id IS NOT OLD.id OR NEW.account_id IS NOT OLD.account_id OR NEW.direction IS NOT OLD.direction OR
  NEW.amount IS NOT OLD.amount OR NEW.currency IS NOT OLD.currency OR NEW.entry_type IS NOT OLD.entry_type OR
  NEW.reference_type IS NOT OLD.reference_type OR NEW.reference_id IS NOT OLD.reference_id OR
  NEW.description IS NOT OLD.description OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at OR
  NEW.branch_id IS NOT OLD.branch_id OR NEW.pop_id IS NOT OLD.pop_id)
BEGIN SELECT RAISE(ABORT,'immutable balance clawback'); END;
CREATE TRIGGER IF NOT EXISTS reseller_wallet_expired_credit BEFORE INSERT ON reseller_wallet_entries
WHEN NEW.delta_minor<0 AND NOT EXISTS(SELECT 1 FROM reseller_wallet_entries WHERE wallet_id=NEW.wallet_id AND ref=NEW.ref)
 AND EXISTS(SELECT 1 FROM reseller_wallets w WHERE w.id=NEW.wallet_id AND w.credit_expires_ms<=unixepoch()*1000)
 AND (SELECT coalesce(sum(delta_minor),0) FROM reseller_wallet_entries WHERE wallet_id=NEW.wallet_id)+NEW.delta_minor<0
BEGIN SELECT RAISE(ABORT,'wallet credit limit expired'); END;
