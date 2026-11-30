-- Each business D1 binding belongs to a single authenticated installation.
ALTER TABLE packages ADD COLUMN network_protocol TEXT CHECK(network_protocol IN ('pppoe','hotspot','static-ip','dhcp','ipoe'));
ALTER TABLE packages ADD COLUMN pppoe_server TEXT;
ALTER TABLE packages ADD COLUMN ip_pool TEXT;
-- WITHOUT ROWID preserves the customer insert ID for subsequent statements in the creation batch.
CREATE TABLE IF NOT EXISTS customer_network_profiles (
 customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
 pppoe_server TEXT,
 ip_pool TEXT,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS package_tariff_rates (
 package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
 scope TEXT NOT NULL,
 buy_minor INTEGER NOT NULL CHECK(typeof(buy_minor)='integer' AND buy_minor BETWEEN 0 AND 10000000000),
 sell_minor INTEGER NOT NULL CHECK(typeof(sell_minor)='integer' AND sell_minor BETWEEN buy_minor AND 10000000000),
 monthly_minor INTEGER NOT NULL CHECK(typeof(monthly_minor)='integer' AND monthly_minor BETWEEN 0 AND 10000000000),
 use_global INTEGER NOT NULL DEFAULT 0 CHECK(use_global IN (0,1)),
 PRIMARY KEY(package_id,scope)
);
CREATE TABLE IF NOT EXISTS tariff_merchant_owners (
 merchant_id INTEGER PRIMARY KEY REFERENCES payment_merchant_accounts(id),
 owner TEXT NOT NULL CHECK(owner IN ('main','local'))
);
CREATE TABLE IF NOT EXISTS tariff_direct_pop_merchants(
 merchant_id INTEGER NOT NULL REFERENCES tariff_merchant_owners(merchant_id) ON DELETE CASCADE,
 pop_id INTEGER NOT NULL REFERENCES pops(id),PRIMARY KEY(merchant_id,pop_id)
);
CREATE TABLE IF NOT EXISTS invoice_tariff_settlements (
 payment_id INTEGER PRIMARY KEY REFERENCES payments(id), invoice_id INTEGER NOT NULL REFERENCES invoices(id),
 merchant_id INTEGER NOT NULL REFERENCES payment_merchant_accounts(id),
 wallet_id INTEGER NOT NULL REFERENCES reseller_wallets(id), flow TEXT NOT NULL CHECK(flow IN ('main','local')),
 buy_minor INTEGER NOT NULL,sell_minor INTEGER NOT NULL,invoice_minor INTEGER NOT NULL,
 gross_minor INTEGER NOT NULL,wholesale_minor INTEGER NOT NULL,
 CHECK(buy_minor>=0 AND sell_minor>=buy_minor AND sell_minor>0 AND invoice_minor>0 AND gross_minor>0 AND wholesale_minor BETWEEN 0 AND gross_minor)
);
CREATE INDEX IF NOT EXISTS invoice_tariff_history ON invoice_tariff_settlements(invoice_id,payment_id);
-- Read the provider-verified merchant inside the same transaction as the receipt.
-- This BEFORE trigger snapshots the split before either legacy wallet trigger runs.
CREATE TRIGGER IF NOT EXISTS apply_verified_package_tariff BEFORE INSERT ON payment_settlements
WHEN NEW.status='auto_settled' AND NEW.settlement_mode='auto' AND NEW.currency='BDT'
 AND NEW.gateway IN ('bkash','nagad') AND NEW.verified_at IS NOT NULL
 AND NEW.verification_source LIKE 'provider-server-verify:%'
 AND (EXISTS(SELECT 1 FROM invoice_tariff_settlements t WHERE t.invoice_id=NEW.invoice_id) OR EXISTS(
 SELECT 1 FROM invoices i JOIN package_tariff_rates t ON t.package_id=i.package_id WHERE i.id=NEW.invoice_id
 AND t.scope IN ('global','branch:'||NEW.branch_id,'pop:'||NEW.pop_id)))
 AND (NEW.pop_id IS NOT NULL OR EXISTS(SELECT 1 FROM reseller_wallets w JOIN reseller_wallet_installation inst ON inst.tenant_id=w.tenant_id WHERE w.scope='branch:'||NEW.branch_id))
 AND EXISTS(SELECT 1 FROM payment_checkout_attempts a JOIN tariff_merchant_owners o ON o.merchant_id=a.merchant_account_id
 WHERE a.invoice_id=NEW.invoice_id AND a.customer_id=NEW.customer_id AND a.gateway=NEW.gateway
 AND a.provider_transaction_id=NEW.transaction_id AND a.status='verified' AND a.environment='live')
BEGIN
 INSERT INTO invoice_tariff_settlements(payment_id,invoice_id,merchant_id,wallet_id,flow,buy_minor,sell_minor,invoice_minor,gross_minor,wholesale_minor)
 WITH history AS (SELECT * FROM invoice_tariff_settlements WHERE invoice_id=NEW.invoice_id),
 effective AS (SELECT CASE WHEN t.use_global=1 THEN g.buy_minor ELSE t.buy_minor END buy_minor,CASE WHEN t.use_global=1 THEN g.sell_minor ELSE t.sell_minor END sell_minor FROM package_tariff_rates t LEFT JOIN package_tariff_rates g ON g.package_id=t.package_id AND g.scope='global' JOIN invoices i ON i.package_id=t.package_id
  WHERE i.id=NEW.invoice_id AND t.scope IN ('global','branch:'||NEW.branch_id,'pop:'||NEW.pop_id)
  ORDER BY CASE WHEN t.scope LIKE 'pop:%' THEN 1 WHEN t.scope LIKE 'branch:%' THEN 2 ELSE 3 END LIMIT 1),
 base AS (SELECT COALESCE((SELECT buy_minor FROM history LIMIT 1),(SELECT buy_minor FROM effective)) buy,
  COALESCE((SELECT sell_minor FROM history LIMIT 1),(SELECT sell_minor FROM effective)) sell,
  CAST(round(NEW.amount*100) AS INTEGER) gross,
  COALESCE((SELECT SUM(gross_minor) FROM history),0) previous,
  COALESCE((SELECT SUM(wholesale_minor) FROM history),0) allocated)
 SELECT NEW.payment_id,i.id,m.id,w.id,o.owner,base.buy,base.sell,CAST(round(i.amount*100) AS INTEGER),base.gross,
  CAST(round((base.previous+base.gross)*(1.0*base.buy/base.sell)) AS INTEGER)-base.allocated
 FROM base JOIN invoices i ON i.id=NEW.invoice_id AND i.customer_id=NEW.customer_id
 JOIN payments p ON p.id=NEW.payment_id AND p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'
 JOIN payment_checkout_attempts a ON a.customer_id=i.customer_id AND a.invoice_id=i.id AND a.gateway=NEW.gateway
  AND a.provider_transaction_id=NEW.transaction_id AND a.amount_minor=base.gross AND a.currency='BDT' AND a.environment='live' AND a.status='verified' AND a.verified_at IS NOT NULL
 JOIN payment_merchant_accounts m ON m.id=a.merchant_account_id AND m.environment='live' AND m.status='verified' AND (m.branch_id IS NEW.branch_id OR (NEW.branch_id IS NULL AND m.pop_id IS NULL AND EXISTS(
 SELECT 1 FROM tariff_direct_pop_merchants g JOIN pops h ON h.id=g.pop_id WHERE g.merchant_id=m.id AND h.id=NEW.pop_id AND h.branch_id IS NULL AND h.status='active' AND h.archived_at IS NULL)))
  AND (m.pop_id IS NULL OR m.pop_id IS NEW.pop_id) AND m.provider=CASE NEW.gateway WHEN 'bkash' THEN 'BKASH_PAYBILL' ELSE 'NAGAD_PAYBILL' END
 JOIN tariff_merchant_owners o ON o.merchant_id=m.id AND (o.owner='main' OR m.pop_id IS NEW.pop_id OR (NEW.branch_id IS NULL AND EXISTS(SELECT 1 FROM tariff_direct_pop_merchants g WHERE g.merchant_id=m.id AND g.pop_id=NEW.pop_id)))
 JOIN reseller_wallet_installation inst ON inst.singleton=1
 JOIN reseller_wallets w ON w.tenant_id=inst.tenant_id AND w.enabled=1 AND w.scope=COALESCE('pop:'||NEW.pop_id,'branch:'||NEW.branch_id)
 WHERE base.sell>0 AND NOT EXISTS(SELECT 1 FROM history WHERE wallet_id<>w.id);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'review merchant, wallet and package tariff before settlement') END;
END;
CREATE TRIGGER IF NOT EXISTS tariff_history_fixed BEFORE UPDATE ON invoice_tariff_settlements BEGIN SELECT RAISE(ABORT,'immutable tariff settlement'); END;
CREATE TRIGGER IF NOT EXISTS tariff_history_retained BEFORE DELETE ON invoice_tariff_settlements BEGIN SELECT RAISE(ABORT,'immutable tariff settlement'); END;
-- A package tariff uses the same wallet and reference as the original percentage rule.
-- Suppress only that legacy posting when a verified receipt has an explicit split.
CREATE TRIGGER IF NOT EXISTS tariff_skip_percentage BEFORE INSERT ON reseller_wallet_entries
 WHEN NEW.rate_bps IS NOT NULL AND EXISTS(SELECT 1 FROM payment_settlements s JOIN invoice_tariff_settlements t
 ON t.payment_id=s.payment_id WHERE NEW.ref='settlement:'||s.id)
 BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS tariff_post_wallet AFTER INSERT ON invoice_tariff_settlements
 BEGIN
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,gross_minor,tenant_minor)
 VALUES(NEW.wallet_id,'tariff-payment:'||NEW.payment_id,CASE NEW.flow WHEN 'main' THEN 'commission' ELSE 'charge' END,
 CASE NEW.flow WHEN 'main' THEN NEW.gross_minor-NEW.wholesale_minor ELSE -NEW.wholesale_minor END,
 NEW.gross_minor,NEW.wholesale_minor);
 END;
