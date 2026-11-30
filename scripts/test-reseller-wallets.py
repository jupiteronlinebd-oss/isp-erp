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
db.executescript("""
ALTER TABLE staff ADD COLUMN is_active INTEGER;
ALTER TABLE staff ADD COLUMN role TEXT;
CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name TEXT,branch_id INTEGER,pop_id INTEGER,status TEXT);
CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,created_at,branch_id,pop_id);
INSERT INTO staff VALUES(10,1,'admin'),(11,1,'admin');
INSERT INTO staff_branch_scopes VALUES(11,1,NULL);
INSERT INTO finance_accounts VALUES(2,'Main',NULL,NULL,'active'),(3,'Branch',1,NULL,'active');
""")
db.executescript(Path("migrations/2026-12-01-wallet-credit-returns.sql").read_text())
def claw(ref,amount,actor=10,account=2,tenant="tenant"):
    db.execute("""INSERT INTO reseller_wallet_clawbacks(tenant_id,wallet_id,reference,amount_minor,account_id,actor_id,reason)
      VALUES(?,1,?,?,?,?, 'Unused funds') ON CONFLICT(tenant_id,reference) DO NOTHING""",(tenant,ref,amount,account,actor))
claw("return",1000)
claw("return",1000)
assert db.execute("SELECT amount,entry_type FROM finance_ledger_entries").fetchall()==[(10,"BALANCE_CLAWBACK")]
assert db.execute("SELECT sum(delta_minor) FROM reseller_wallet_entries WHERE wallet_id=1").fetchone()==(500,)
for args in [("excess",501),("scoped",1,11),("branch",1,10,3),("other",1,10,2,"other-tenant")]:
    try:claw(*args)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError(args)
for sql in ["DELETE FROM reseller_wallet_clawbacks","UPDATE reseller_wallet_clawbacks SET reason='changed'",
            "UPDATE finance_ledger_entries SET amount=1","DELETE FROM reseller_wallet_entries WHERE ref LIKE 'clawback:%'"]:
    try:db.execute(sql)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError(sql)
db.execute("UPDATE reseller_wallets SET credit_limit_minor=0 WHERE id=2")
assert db.execute("SELECT sum(delta_minor) FROM reseller_wallet_entries WHERE wallet_id=2").fetchone()==(-3000,)
db.execute("UPDATE reseller_wallets SET enabled=1,credit_limit_minor=100000,credit_expires_ms=1 WHERE id=2")
try:db.execute("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(2,'expired','charge',-1)")
except sqlite3.IntegrityError:pass
else:raise AssertionError("expired credit")
print("Clawback replay, positive balance ceiling, ISP posting, immutable reason, tenant/branch checks and credit expiry passed")

db.execute("CREATE TABLE enterprise_staff_scopes(staff_id INTEGER)")
migration = Path("migrations/2026-12-03-clawback-reversals.sql").read_text()
db.executescript(migration)
db.executescript(migration)
for tenant,actor in [("other",10),("tenant",11)]:
    try:db.execute("INSERT INTO reseller_wallet_clawback_reversals VALUES(1,?,?,'correction',CURRENT_TIMESTAMP)",(tenant,actor))
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("reversal scope")
for _ in range(2):
    db.execute("INSERT INTO reseller_wallet_clawback_reversals(clawback_id,tenant_id,actor_id,reason) VALUES(1,'tenant',10,'correction') ON CONFLICT DO NOTHING")
assert db.execute("SELECT SUM(delta_minor) FROM reseller_wallet_entries WHERE wallet_id=1").fetchone()==(1500,)
assert db.execute("SELECT direction,amount FROM finance_ledger_entries ORDER BY id").fetchall()==[('in',10),('out',10)]
for sql in ["DELETE FROM reseller_wallet_clawback_reversals","DELETE FROM reseller_wallet_entries WHERE ref='clawback-reversal:1'","DELETE FROM finance_ledger_entries WHERE direction='out'"]:
    try:db.execute(sql)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError(sql)
print("Atomic clawback reversal, replay, tenant scope and immutable ledger passed")
