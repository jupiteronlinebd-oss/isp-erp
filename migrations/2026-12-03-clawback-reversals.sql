CREATE TABLE IF NOT EXISTS reseller_wallet_clawback_reversals (
  clawback_id INTEGER PRIMARY KEY REFERENCES reseller_wallet_clawbacks(id),
  tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
  actor_id INTEGER NOT NULL REFERENCES staff(id),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS wallet_reverse_clawback AFTER INSERT ON reseller_wallet_clawback_reversals
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM reseller_wallet_clawbacks c
    JOIN reseller_wallets w ON w.id=c.wallet_id AND w.tenant_id=c.tenant_id
    JOIN finance_accounts a ON a.id=c.account_id
    WHERE c.id=NEW.clawback_id AND c.tenant_id=NEW.tenant_id AND w.enabled=1
      AND a.branch_id IS NULL AND a.pop_id IS NULL AND a.status='active'
  ) THEN RAISE(ABORT,'original clawback unavailable') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM staff s WHERE s.id=NEW.actor_id AND s.is_active=1 AND s.role IN ('admin','super_admin')
      AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes x WHERE x.staff_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes x WHERE x.staff_id=s.id)
  ) THEN RAISE(ABORT,'head office administrator required') END;
  INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,tenant_minor,actor_id)
    SELECT wallet_id,'clawback-reversal:'||id,'funding',amount_minor,-amount_minor,NEW.actor_id
    FROM reseller_wallet_clawbacks WHERE id=NEW.clawback_id;
  INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by)
    SELECT account_id,'out',amount_minor/100.0,'BDT','BALANCE_CLAWBACK_REVERSAL','wallet_clawback',CAST(id AS TEXT)||':reversal',NEW.reason,NEW.actor_id
    FROM reseller_wallet_clawbacks WHERE id=NEW.clawback_id;
END;
CREATE TRIGGER IF NOT EXISTS wallet_reversal_no_update BEFORE UPDATE ON reseller_wallet_clawback_reversals
BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER IF NOT EXISTS wallet_reversal_no_delete BEFORE DELETE ON reseller_wallet_clawback_reversals
BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER IF NOT EXISTS wallet_reversal_entry_no_update BEFORE UPDATE ON reseller_wallet_entries WHEN OLD.ref GLOB 'clawback-reversal:*'
BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER IF NOT EXISTS wallet_reversal_entry_no_delete BEFORE DELETE ON reseller_wallet_entries WHEN OLD.ref GLOB 'clawback-reversal:*'
BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
