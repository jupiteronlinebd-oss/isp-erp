import sqlite3
from pathlib import Path
db=sqlite3.connect(":memory:")
db.executescript("""CREATE TABLE jos_inventory_branches(id INTEGER PRIMARY KEY);CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,name TEXT);
CREATE TABLE staff(id INTEGER PRIMARY KEY);CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key UNIQUE,module,action,description);
CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);CREATE TABLE role_permissions(role_id,permission_id,allowed);
CREATE TABLE customers(id INTEGER PRIMARY KEY);
CREATE TABLE jos_inventory_branch_stock(branch_id,inventory_item_id,quantity REAL,reserved_quantity REAL DEFAULT 0,updated_at,PRIMARY KEY(branch_id,inventory_item_id));
""")
db.executescript(Path("migrations/2026-11-10-jos-inventory-foundation.sql").read_text())
db.executescript(Path("migrations/2026-11-30-inventory-pos.sql").read_text())
def post(n,kind,branch,lines):
    with db:
        db.execute("INSERT INTO inventory_pos_documents VALUES(?,'t',?,?,?,'Walk-in',1,'hash',CURRENT_TIMESTAMP)",(n,branch,"ref"+str(n),kind))
        for i,(item,qty,price,serial) in enumerate(lines):
            db.execute("INSERT INTO inventory_pos_lines VALUES(?,?,?,'item',?,NULL,?,?,?)",(n,i,item,serial,qty,price,(qty*price+500)//1000))
post(1,"purchase",1,[(1,2500,200,None),(2,1000,1700,"ABC")])
post(2,"sale",1,[(1,1250,220,None),(2,1000,2000,"ABC")])
for n,branch,lines in [(3,1,[(1,500,220,None),(2,1000,1800,"ABC")]),(4,2,[(1,1000,200,None)]),(5,1,[(1,1400,200,None)])]:
    try:post(n,"sale",branch,lines)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError("Unfulfillable invoice accepted")
assert db.execute("SELECT quantity FROM jos_inventory_branch_stock WHERE inventory_item_id=1").fetchone()==(1.25,)
assert db.execute("SELECT count(*) FROM inventory_pos_documents").fetchone()==(2,)
assert db.execute("SELECT status FROM jos_inventory_serial_units WHERE serial_number='ABC'").fetchone()==("sold",)
assert db.execute("SELECT sum(line_minor) FROM inventory_pos_lines WHERE document_id=2").fetchone()==(2275,)
assert db.execute("SELECT count(*) FROM jos_inventory_stock_ledger").fetchone()==(4,)
print("POS fractional inventory, external invoice, serial consumption, atomic rollback and branch confinement passed")
