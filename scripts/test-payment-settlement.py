"""Isolated SQLite payment-settlement migration / non-destructive source contract.

Runs only in memory. No live credentials, Cloudflare D1, merchant callbacks,
bKash/Nagad gateway accounts, router tokens or PPPoE devices are touched.
"""
from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
db=sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,payment_status TEXT);
CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT);
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,name TEXT,status TEXT DEFAULT 'active',archived_at TEXT);
CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,name TEXT,status TEXT DEFAULT 'active');
CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT UNIQUE);
CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
INSERT INTO staff VALUES(1,'Real Staff');
INSERT INTO customers VALUES(1,'Existing Subscriber');
INSERT INTO invoices VALUES(1,1,1000.0);
INSERT INTO payments VALUES(1,1,1,300.0,'pending');
INSERT INTO branches VALUES(1,'Existing Branch');
INSERT INTO pops(id,branch_id,name) VALUES(1,1,'Existing POP');
INSERT INTO roles VALUES(1,'admin'),(2,'manager'),(3,'viewer');
""")
protected_tables=("staff","customers","invoices","payments","branches","pops","roles")
before={t:db.execute("SELECT * FROM "+t).fetchall() for t in protected_tables}
sql=(ROOT/"migrations"/"0137_payment_settlement_migration.sql").read_text("utf8")
lower=sql.lower()
for forbidden in ("drop table", "delete from payments", "delete from customers",
                  "delete from invoices", "truncate table", "update payments", "update invoices"):
    assert forbidden not in lower, forbidden
assert "create table if not exists" in lower
db.executescript(sql)
db.executescript(sql) # safe and idempotent twice
for table in protected_tables:
    assert db.execute("SELECT * FROM "+table).fetchall()==before[table],table
modes=db.execute("SELECT gateway,settlement_mode FROM payment_gateway_settlement_modes ORDER BY gateway").fetchall()
assert len(modes)==6 and all(mode=="manual" for gateway,mode in modes),modes
assert db.execute("SELECT COUNT(*) FROM payment_settlements").fetchone()[0]==0
assert db.execute("SELECT COUNT(*) FROM role_permissions WHERE allowed=1").fetchone()[0]==5
db.execute("INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,amount,transaction_id) VALUES(1,1,1,1,1,'bkash','manual',300.0,'verified-only-123')")
try:
    db.execute("INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,amount) VALUES(1,1,1,1,1,'bkash','manual',300.0)")
    raise AssertionError("Duplicate settlement accepted")
except sqlite3.IntegrityError:
    pass
assert db.execute("SELECT payment_status FROM payments WHERE id=1").fetchone()[0]=="pending"
settings=(ROOT/"app/routes/settings-payments.tsx").read_text("utf8")
settlements=(ROOT/"app/routes/payment-settlements.tsx").read_text("utf8")
engine=(ROOT/"app/lib/payment-settlement.server.ts").read_text("utf8")
api=(ROOT/"app/routes/api.payment-approvals.tsx").read_text("utf8")
assert "isSameOrigin(request)" in settings and "isSameOrigin(request)" in settlements
assert "payment-settlement.server" not in settings and "payment-settlement.constants" in settings
assert 'hasPermission(session,"billing.collect")' in settlements
assert "getPaymentSettlementScope" in engine and "getPaymentSettlementScope" in api
# Keep this migration/source check independent of UPDATE column order. Actual
# status, paid/due totals and rollback are asserted against SQLite by the
# payment-partial-accounting and payment-approval-accounting runtime suites.
assert "finance_ledger_entries" in engine and "UPDATE invoices SET " in engine
assert "verifiedByServer" in engine and "provider-server-verify" in engine
assert "Verified live order required" in engine
assert "Merchant scope mismatch" in engine
assert "Gateway requires manual settlement" in engine
assert "payment_reference_registry" in engine and "SKIPPED_MANUAL_BLOCK" in engine
assert "PENDING_ACK" in engine and "last_synced_state" in engine
assert "requestConnection(" not in engine and "restoreCustomer(" not in engine
assert "DROP TABLE" not in sql and "DELETE FROM payments" not in sql
print("PASS: additive idempotent migration; 6 manual defaults; old finance data preserved; unique settlement; RBAC/branch gate; provider fail-closed")


# PR #472: merchant-account and gateway-scope migrations must be additive,
# repeatable and inert until a verified provider adapter is configured.
for migration in ("0138_payment_gateway_scopes.sql", "0139_payment_merchant_accounts.sql"):
    extra=(ROOT/"migrations"/migration).read_text("utf8")
    for forbidden in ("drop table", "truncate table", "delete from payments",
                      "delete from invoices", "update payments", "update invoices"):
        assert forbidden not in extra.lower(), (migration,forbidden)
    db.executescript(extra)
    db.executescript(extra)
for table in protected_tables:
    assert db.execute("SELECT * FROM "+table).fetchall()==before[table],table
assert db.execute("SELECT COUNT(*) FROM payment_gateway_scopes").fetchone()[0]==0
assert db.execute("SELECT COUNT(*) FROM payment_merchant_accounts").fetchone()[0]==0
db.execute("INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal) VALUES('bkash',1,NULL,'customer')")
try:
    db.execute("INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal) VALUES('bkash',1,NULL,'customer')")
    raise AssertionError("Duplicate branch-wide scope accepted")
except sqlite3.IntegrityError:
    pass
assert db.execute("SELECT enabled FROM payment_gateway_scopes").fetchone()[0]==0
db.execute("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,environment,merchant_id,encrypted_credentials,encryption_iv) VALUES('bkash','Sandbox',1,'sandbox','[encrypted]','dummy-ciphertext','dummy-iv')")
assert db.execute("SELECT status FROM payment_merchant_accounts").fetchone()[0]=='draft'
assert db.execute("SELECT payment_status FROM payments WHERE id=1").fetchone()[0]=='pending'
print("PASS: PR #472 migrations idempotent; legacy data intact; scopes disabled; merchants draft; duplicate branch scopes rejected")

# Future checkout tables are additive, idempotent, and cannot post a payment.
checkout=(ROOT/"migrations"/"0140_payment_checkout_attempts.sql").read_text("utf8")
for forbidden in ("drop table","truncate table","update payments","update invoices","delete from payments"):
    assert forbidden not in checkout.lower(),forbidden
db.executescript(checkout)
db.executescript(checkout)
for table in protected_tables:
    assert db.execute("SELECT * FROM "+table).fetchall()==before[table],table
assert db.execute("SELECT COUNT(*) FROM payment_checkout_attempts").fetchone()[0]==0
assert db.execute("SELECT COUNT(*) FROM payment_checkout_events").fetchone()[0]==0
db.execute("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,environment) VALUES('order-001',1,'bkash',1,1,100000,'sandbox')")
try:
    db.execute("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,environment) VALUES('order-001',1,'bkash',1,1,100000,'sandbox')")
    raise AssertionError("Duplicate order accepted")
except sqlite3.IntegrityError:
    pass
db.execute("INSERT INTO payment_checkout_events(attempt_id,event_key,event_type) VALUES(1,'callback-001','received')")
try:
    db.execute("INSERT INTO payment_checkout_events(attempt_id,event_key,event_type) VALUES(1,'callback-001','received')")
    raise AssertionError("Duplicate callback accepted")
except sqlite3.IntegrityError:
    pass
assert db.execute("SELECT payment_status FROM payments WHERE id=1").fetchone()[0]=="pending"
print("PASS: inert checkout migration; unique orders/events; legacy payments unchanged")

# Phase 1 source-contract checks supplement the isolated migration checks.
# These do not claim full runtime integration or live provider/agent acceptance.
route=(ROOT/"app/routes/api.paybill-payment.ts").read_text("utf8")
verifier=(ROOT/"app/lib/payment-provider-verification.server.ts").read_text("utf8")
collection=(ROOT/"app/routes/daily-collection.tsx").read_text("utf8")
assert 'verification.kind==="callback_authenticated"' in route
assert 'secret.verificationMode!=="callback"' in route
assert 'matchesApiKey(header||alternate,secret.apiKey||"")' in route
assert 'equalSecret(input.authorization,m.authorizationToken)' in verifier
assert 'equalSecret(c.creditShortCode,m.creditShortCode)' in verifier
assert 's==="Completed"||s==="Success"' in verifier
assert 'identity.environment!=="live"' in route
assert 'if(!match.matched)return review(match.reason)' in route
assert 'no_unique_payable_invoice' in route
assert 'payment_reference_registry' in route and 'unmatched_payments' in route
assert 'verifiedByServer:true' in route
assert 'provider-server-verify:authenticated-callback' in route
assert 'Payment Received Successfully' in route
assert 'PaymentSettlementEngine.executeFinalSettlement' in api
assert 'duration_days' in engine and 'COALESCE(is_vip,0)=0' in engine
assert "d.manual_override=0" in engine
assert "requested_by_staff_id IS NULL" in engine
assert 'ACKNOWLEDGED' in engine and 'PENDING_ACK' in engine
assert 'Automatically Settled' in collection and 'Attention Required' in collection and 'Manually Settled' in collection
# Database negative cases: sandbox, merchant/customer/amount mismatch, duplicate provider transaction.
db.execute("UPDATE payment_checkout_attempts SET provider_transaction_id='SYNTHETIC-TX-1' WHERE id=1")
for invalid in (
    "INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,environment,provider_transaction_id) VALUES('duplicate-tx',1,'bkash',1,1,100000,'sandbox','SYNTHETIC-TX-1')",
    "INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,environment) VALUES('zero-amount',1,'bkash',1,1,0,'sandbox')",
    "INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,environment) VALUES('wrong-env',1,'bkash',1,1,100000,'unknown')",
):
    try:
        db.execute(invalid)
        raise AssertionError("Invalid checkout accepted")
    except sqlite3.IntegrityError:
        pass
assert db.execute("SELECT COUNT(*) FROM payment_checkout_attempts WHERE environment='live' AND status='verified' AND verified_at IS NOT NULL").fetchone()[0]==0
assert db.execute("SELECT payment_status FROM payments WHERE id=1").fetchone()[0]=="pending"
print("PASS: Phase 1 source contracts and isolated checkout constraints (not end-to-end settlement)")

# Apply new migrations to the isolated existing fixture, not production.
db.executescript((ROOT/"migrations/2026-11-29-payment-gateway-rbac.sql").read_text("utf8"))
db.executescript((ROOT/"migrations/2026-11-29-payment-merchant-validity.sql").read_text("utf8"))
assert db.execute("SELECT activation_at_ms,expiry_at_ms FROM payment_merchant_accounts WHERE id=1").fetchone()==(None,None)
assert db.execute("SELECT COUNT(*) FROM permissions WHERE permission_key IN ('payment.view','payment.configure','payment.approve_settlement','payment.reveal_secret')").fetchone()[0]==4
assert db.execute("SELECT COUNT(*) FROM role_permissions r JOIN permissions p ON p.id=r.permission_id WHERE p.permission_key='payment.reveal_secret' AND r.allowed=1").fetchone()[0]==0
portal=(ROOT/"app/lib/billing-portal.server.ts").read_text("utf8")
import re
query=re.search(r'env.DB.prepare\(`(SELECT m.id,m.provider FROM payment_merchant_accounts[\s\S]+?ORDER BY \(m.pop_id IS NOT NULL\) DESC,m.id)`\)',portal).group(1)
extended=(ROOT/"migrations/2026-11-29-payment-portal-reseller-scopes.sql").read_text("utf8")
db.executescript(extended)
db.executescript(extended)
policy_source=(ROOT/"app/lib/payment-tenant-policy.server.ts").read_text("utf8")
predicate=re.search(r"export const merchantPortalScopeSql = `([\s\S]+?)`;",policy_source).group(1)
query=query.replace("${merchantPortalScopeSql}",predicate)
def portal_args(tenant="owner_standalone",kind="customer_portal",pop=None,reseller=None):
    return (tenant,tenant,kind,tenant,kind,pop,reseller)
def portal_query(branch,pop,now1,now2,legacy_pop):
    return [(row[1],) for row in db.execute(query,(branch,pop,now1,now2,"customer",legacy_pop,*portal_args()))]
db.execute("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,pop_id,environment,merchant_id,encrypted_credentials,encryption_iv,status,activation_at_ms,expiry_at_ms) VALUES('NAGAD_PAYBILL','Synthetic',1,1,'live','[encrypted]','fixture','fixture','verified',100,200)")
db.execute("INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled) VALUES('NAGAD_PAYBILL',1,NULL,'customer',1)")
assert portal_query(1,1,150,150,1)==[('NAGAD_PAYBILL',)]
assert portal_query(1,1,200,200,1)==[]
assert portal_query(1,1,99,99,1)==[]
assert portal_query(1,2,150,150,2)==[]
db.execute("INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled) VALUES('NAGAD_PAYBILL',1,1,'customer',0)")
assert portal_query(1,1,150,150,1)==[]
for table in protected_tables:
    assert db.execute("SELECT * FROM "+table).fetchall()==before[table],table
print("PASS: RBAC migration, validity boundaries, portal exact POP denial, no legacy data changes")

# Account-specific overlay: no grants preserves only the legacy customer
# path. Disabled marker never restores legacy after explicit configuration.
def allowed(account,tenant="owner_standalone",kind="customer_portal",pop=None,reseller=None):
    return bool(db.execute("SELECT 1 FROM payment_merchant_accounts m WHERE m.id=? AND "+predicate,(account,*portal_args(tenant,kind,pop,reseller))).fetchone())
def grant(account,tenant,kind,pop=None,reseller=None,enabled=1):
    db.execute("INSERT INTO payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled) VALUES(?,?,?,?,?,?)",(account,tenant,kind,pop,reseller,enabled))
assert allowed(1) and not allowed(1,kind="pop_portal",pop=1)
assert not allowed(1,tenant=None)
grant(1,"owner_standalone","customer_portal",enabled=0)
assert not allowed(1)
grant(1,"owner_standalone","pop_portal",pop=1)
grant(1,"owner_standalone","pop_client_portal",pop=1)
assert allowed(1,kind="pop_portal",pop=1)
assert allowed(1,kind="pop_client_portal",pop=1)
assert not allowed(1,kind="pop_portal",pop=2)
assert not allowed(1,tenant="other-isp",kind="pop_portal",pop=1)
db.execute("INSERT INTO bw_resellers VALUES(1,'Synthetic reseller','active')")
grant(1,"owner_standalone","bw_reseller_portal",reseller=1)
assert allowed(1,kind="bw_reseller_portal",reseller=1)
assert not allowed(1,kind="bw_reseller_portal",reseller=2)
db.execute("UPDATE bw_resellers SET status='inactive' WHERE id=1")
assert not allowed(1,kind="bw_reseller_portal",reseller=1)
db.execute("UPDATE pops SET status='inactive' WHERE id=1")
assert not allowed(1,kind="pop_portal",pop=1)
db.execute("UPDATE pops SET status='active' WHERE id=1")
for invalid in [
    (1,"owner_standalone","pop_portal",None,None),
    (1,"owner_standalone","customer_portal",1,None),
    (1,"owner_standalone","bw_reseller_portal",1,1),
    (1,"owner_standalone","pop_portal",1,None),
    (1,"owner_standalone","bw_reseller_portal",None,99),
    (99,"owner_standalone","customer_portal",None,None),
]:
    try:
        grant(*invalid)
        raise AssertionError("Invalid/duplicate portal mapping accepted")
    except sqlite3.IntegrityError:
        pass
db.execute("UPDATE payment_gateway_extended_scopes SET is_enabled=1 WHERE merchant_account_id=1 AND portal_type='customer_portal'")
assert allowed(1)
grant(2,"other-isp","customer_portal")
assert not allowed(2) and allowed(2,tenant="other-isp")
assert "merchantPortalScopeSql" in engine and "permitsMerchantPortal" in route
assert "merchantPortalScopeSql" in portal and "permitsMerchantPortal" in (ROOT/"app/routes/api.paybill-query.ts").read_text("utf8")
for table in protected_tables:
    assert db.execute("SELECT * FROM "+table).fetchall()==before[table],table
print("PASS: extended portal overlay, tenant denial, explicit disable, exact POP/reseller, FK/unique constraints, legacy preservation")
