CREATE TABLE IF NOT EXISTS wallet_refund_policies(
 tenant_id TEXT NOT NULL,scope TEXT NOT NULL,policy TEXT NOT NULL CHECK(policy IN('approval','grace','prorated','none')),
 destination TEXT NOT NULL CHECK(destination IN('customer','wallet','split')), wallet_bps INTEGER NOT NULL CHECK(wallet_bps BETWEEN 0 AND 10000),
 grace_days INTEGER NOT NULL CHECK(grace_days BETWEEN 0 AND 31),updated_by INTEGER NOT NULL REFERENCES staff(id),revision INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,scope),CHECK(scope<>'direct' OR destination='customer')
);
CREATE TABLE IF NOT EXISTS wallet_unused_returns(
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,invoice_id INTEGER NOT NULL REFERENCES invoices(id),customer_id INTEGER NOT NULL REFERENCES customers(id),
 scope TEXT NOT NULL,wallet_id INTEGER REFERENCES reseller_wallets(id),policy TEXT NOT NULL,destination TEXT NOT NULL,
 start_date TEXT NOT NULL,end_date TEXT NOT NULL,stopped_on TEXT NOT NULL,source_minor INTEGER NOT NULL CHECK(source_minor>0),
 wallet_minor INTEGER NOT NULL CHECK(wallet_minor>=0),customer_minor INTEGER NOT NULL CHECK(customer_minor>=0),
 requested_by INTEGER NOT NULL REFERENCES staff(id),reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(tenant_id,invoice_id),
 CHECK(wallet_minor+customer_minor BETWEEN 1 AND source_minor),CHECK(wallet_minor=0 OR wallet_id IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS wallet_return_approvals(
 return_id INTEGER PRIMARY KEY REFERENCES wallet_unused_returns(id),actor_id INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS wallet_return_verify BEFORE INSERT ON wallet_return_approvals BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM wallet_unused_returns r JOIN invoices i ON i.id=r.invoice_id AND i.customer_id=r.customer_id
  JOIN customers c ON c.id=i.customer_id JOIN staff s ON s.id=NEW.actor_id
  WHERE r.id=NEW.return_id AND i.archived_at IS NULL AND i.status='paid' AND c.status IN('inactive','left','blocked','terminated')
  AND s.is_active=1 AND s.role IN('admin','super_admin')
  AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id)
  AND (r.policy<>'approval' OR NEW.actor_id<>r.requested_by)
  AND r.source_minor<=ROUND(i.amount*100)
  AND r.source_minor<=(SELECT coalesce(sum(round(p.amount*100)),0) FROM payments p WHERE p.invoice_id=i.id AND p.customer_id=c.id AND p.payment_status='completed')
  AND (r.wallet_minor=0 OR EXISTS(SELECT 1 FROM reseller_wallets w WHERE w.id=r.wallet_id AND w.scope=r.scope AND w.tenant_id=r.tenant_id AND w.enabled=1))
 ) THEN RAISE(ABORT,'return evidence changed') END;
END;
CREATE TRIGGER IF NOT EXISTS wallet_return_apply AFTER INSERT ON wallet_return_approvals BEGIN
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id)
 SELECT wallet_id,'unused-return:'||id,'funding',wallet_minor,NEW.actor_id FROM wallet_unused_returns WHERE id=NEW.return_id AND wallet_minor>0;
END;
CREATE TRIGGER IF NOT EXISTS wallet_unused_return_no_delete BEFORE DELETE ON wallet_unused_returns BEGIN SELECT RAISE(ABORT,'immutable return'); END;
CREATE TRIGGER IF NOT EXISTS wallet_unused_return_no_update BEFORE UPDATE ON wallet_unused_returns BEGIN SELECT RAISE(ABORT,'immutable return'); END;
CREATE TRIGGER IF NOT EXISTS wallet_return_approval_no_delete BEFORE DELETE ON wallet_return_approvals BEGIN SELECT RAISE(ABORT,'immutable approval'); END;
CREATE TRIGGER IF NOT EXISTS wallet_return_approval_no_update BEFORE UPDATE ON wallet_return_approvals BEGIN SELECT RAISE(ABORT,'immutable approval'); END;
CREATE TRIGGER IF NOT EXISTS wallet_return_entry_no_delete BEFORE DELETE ON reseller_wallet_entries WHEN OLD.ref GLOB 'unused-return:*' BEGIN SELECT RAISE(ABORT,'immutable return'); END;
CREATE TRIGGER IF NOT EXISTS wallet_return_entry_no_update BEFORE UPDATE ON reseller_wallet_entries WHEN OLD.ref GLOB 'unused-return:*' BEGIN SELECT RAISE(ABORT,'immutable return'); END;
CREATE INDEX IF NOT EXISTS idx_wallet_return_customer ON wallet_unused_returns(customer_id,tenant_id);
