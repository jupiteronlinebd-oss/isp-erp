CREATE TABLE IF NOT EXISTS reseller_wallet_installation (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),tenant_id TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS reseller_wallets (
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 scope TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN('prepaid','postpaid')),
 rate_bps INTEGER NOT NULL CHECK(rate_bps BETWEEN 0 AND 10000),
 credit_limit_minor INTEGER NOT NULL CHECK(credit_limit_minor>=0),enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 revision INTEGER NOT NULL DEFAULT 1,UNIQUE(tenant_id,scope)
);
CREATE TABLE IF NOT EXISTS reseller_wallet_entries (
 id INTEGER PRIMARY KEY,wallet_id INTEGER NOT NULL REFERENCES reseller_wallets(id),ref TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('commission','funding','charge')),delta_minor INTEGER NOT NULL,
 gross_minor INTEGER NOT NULL DEFAULT 0,tenant_minor INTEGER NOT NULL DEFAULT 0,rate_bps INTEGER,actor_id INTEGER REFERENCES staff(id),
 noted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(wallet_id,ref)
);
CREATE TRIGGER IF NOT EXISTS reseller_wallet_debit_limit BEFORE INSERT ON reseller_wallet_entries
WHEN NEW.delta_minor<0 AND NOT EXISTS(SELECT 1 FROM reseller_wallet_entries WHERE wallet_id=NEW.wallet_id AND ref=NEW.ref)
BEGIN
 SELECT CASE WHEN (SELECT coalesce(sum(delta_minor),0) FROM reseller_wallet_entries WHERE wallet_id=NEW.wallet_id)+NEW.delta_minor <
  (SELECT CASE mode WHEN 'prepaid' THEN 0 ELSE -credit_limit_minor END FROM reseller_wallets WHERE id=NEW.wallet_id)
  THEN RAISE(ABORT,'wallet credit limit exceeded') END;
END;
CREATE TRIGGER IF NOT EXISTS reseller_wallet_commission_insert AFTER INSERT ON payment_settlements WHEN NEW.status='auto_settled' AND NEW.settlement_mode='auto' AND NEW.verified_at IS NOT NULL
 AND coalesce(NEW.verification_source,'')<>'' AND coalesce(NEW.transaction_id,'')<>'' AND NEW.currency='BDT'
BEGIN
  INSERT OR IGNORE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,gross_minor,tenant_minor,rate_bps)
  SELECT w.id,'settlement:'||NEW.id,'commission',CAST((s.gross*w.rate_bps+5000)/10000 AS INTEGER),s.gross,
    s.gross-CAST((s.gross*w.rate_bps+5000)/10000 AS INTEGER),w.rate_bps
  FROM reseller_wallets w JOIN reseller_wallet_installation i ON i.tenant_id=w.tenant_id
  JOIN (SELECT CAST(round(NEW.amount*100) AS INTEGER) AS gross) s
  WHERE w.enabled=1 AND s.gross BETWEEN 1 AND 100000000000
  AND w.scope=COALESCE((SELECT 'reseller:'||a.reseller_id FROM expired_portal_reseller_customers a
    WHERE a.tenant_id=i.tenant_id AND a.customer_id=NEW.customer_id),'pop:'||NEW.pop_id);
END;
CREATE TRIGGER IF NOT EXISTS reseller_wallet_commission_update AFTER UPDATE OF status,verified_at ON payment_settlements
WHEN OLD.status<>'auto_settled' AND NEW.status='auto_settled' AND NEW.settlement_mode='auto' AND NEW.verified_at IS NOT NULL
 AND coalesce(NEW.verification_source,'')<>'' AND coalesce(NEW.transaction_id,'')<>'' AND NEW.currency='BDT'
BEGIN
  INSERT OR IGNORE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,gross_minor,tenant_minor,rate_bps)
  SELECT w.id,'settlement:'||NEW.id,'commission',CAST((s.gross*w.rate_bps+5000)/10000 AS INTEGER),s.gross,
    s.gross-CAST((s.gross*w.rate_bps+5000)/10000 AS INTEGER),w.rate_bps
  FROM reseller_wallets w JOIN reseller_wallet_installation i ON i.tenant_id=w.tenant_id
  JOIN (SELECT CAST(round(NEW.amount*100) AS INTEGER) AS gross) s
  WHERE w.enabled=1 AND s.gross BETWEEN 1 AND 100000000000
  AND w.scope=COALESCE((SELECT 'reseller:'||a.reseller_id FROM expired_portal_reseller_customers a
    WHERE a.tenant_id=i.tenant_id AND a.customer_id=NEW.customer_id),'pop:'||NEW.pop_id);
END;
