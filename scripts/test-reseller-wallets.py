from pathlib import Path
import sqlite3
db=sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,customer_id,pop_id,status,settlement_mode,verified_at,verification_source,transaction_id,currency,amount);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
CREATE TABLE staff(id INTEGER PRIMARY KEY);
""")
db.executescript(Path("migrations/2026-11-30-reseller-wallets.sql").read_text())
db.executescript("""
INSERT INTO reseller_wallet_installation VALUES(1,'tenant');
INSERT INTO reseller_wallets(tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES('tenant','pop:1','prepaid',1500,0,1),('tenant','reseller:5','postpaid',2000,3000,1);
INSERT INTO expired_portal_reseller_customers VALUES('tenant',2,5);
INSERT INTO payment_settlements VALUES(1,1,1,'pending','auto',NULL,NULL,'tx-1','BDT',100.01);
INSERT INTO payment_settlements VALUES(2,2,1,'auto_settled','auto','today','verified','tx-2','BDT',123.45);
UPDATE payment_settlements SET status='auto_settled',verified_at='today',verification_source='verified' WHERE id=1;
UPDATE payment_settlements SET status='auto_settled' WHERE id=1;
""")
assert db.execute("SELECT scope,delta_minor,tenant_minor FROM reseller_wallet_entries JOIN reseller_wallets ON wallet_id=reseller_wallets.id ORDER BY scope").fetchall()==[("pop:1",1500,8501),("reseller:5",2469,9876)]
db.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(2,'charge','charge',-5469)")
for wallet,delta in [(1,-1501),(2,-1)]:
    try:db.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(?,'extra','charge',?)",(wallet,delta))
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("credit floor")
db.execute("UPDATE reseller_wallets SET enabled=0 WHERE id=2")
db.execute("INSERT INTO payment_settlements VALUES(3,2,1,'auto_settled','auto','today','verified','tx-3','BDT',12.00)")
db.execute("INSERT INTO payment_settlements VALUES(4,1,1,'auto_settled','auto',NULL,NULL,'tx-4','BDT',12.00)")
assert db.execute("SELECT count(*) FROM reseller_wallet_entries WHERE kind='commission'").fetchone()==(2,)
print("Verified settlement split, rounding, reseller priority, retry, disabled wallet and credit floor passed")
