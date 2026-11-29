import sqlite3
from pathlib import Path
db=sqlite3.connect(":memory:")
db.executescript("CREATE TABLE staff(id);CREATE TABLE finance_ledger_entries(id);CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key UNIQUE,module,action,description);CREATE TABLE roles(id,role_key);CREATE TABLE role_permissions(role_id,permission_id,allowed);")
db.executescript(Path("migrations/2026-11-30-accounting-journal.sql").read_text())
def post(ref,kind,net,vat=0,sd=0,inv=None,tenant="t"):
    with db:
        return db.execute("INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,vendor_invoice,actor_id) VALUES(?,?,'2026-10-01',?,'Alice',?,?,?,?,1)",(tenant,ref,kind,net,vat,sd,inv)).lastrowid
post("sale","income",20000,3000)
v=post("vendor","vendor_invoice",4000,600)
post("settle","vendor_payment",3000,inv=v)
post("other-exp","expense",200,30,10)
post("adj","output_increase",0,20,3)
for tenant,amt in [("t",1601),("another",100)]:
    try:post("excess","vendor_payment",amt,inv=v,tenant=tenant)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("Unfunded vendor payment")
assert not db.execute("SELECT voucher_id FROM accounting_postings GROUP BY voucher_id HAVING sum(amount_minor)<>0").fetchall()
totals=dict(db.execute("SELECT account,sum(amount_minor) FROM accounting_postings GROUP BY account"))
assert -totals["revenue"]-totals["expense"]==15800 and totals["payable"]==-1600
assert totals["vat_output"]==-3020 and totals["vat_input"]==630
print("Balanced journals, monthly profit, tax separation, vendor partial payment and tenant isolation passed")
