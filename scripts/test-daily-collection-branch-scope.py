"""Fail-closed read-scope regression for Daily Collection, no production DB access."""
from pathlib import Path
import re
import sqlite3

route = Path("app/routes/daily-collection.tsx").read_text("utf8")
helper = Path("app/lib/customer-branch-scope.server.ts").read_text("utf8")
assert 'import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";' in route
assert "const staffCustomerScopeSql=STAFF_CUSTOMER_SCOPE_SQL;" in route
match = re.search(r"export const STAFF_CUSTOMER_SCOPE_SQL = \x60(EXISTS\(.*?\))\x60;", helper, re.S)
assert match, "expected a parameterized staff/customer scope predicate"
predicate = match.group(1)
assert "scoped_staff.staff_id=?" in predicate
assert "scoped_staff.branch_id=scoped_router.branch_id" in predicate
assert "scoped_staff.pop_id IS NULL OR scoped_staff.pop_id=scoped_router.pop_id" in predicate
assert "scoped_router.is_active=1" in predicate
assert "scoped_c.archived_at IS NULL" in predicate
assert "customer_network_devices" in predicate
assert "conflicting_device.router_id<>scoped_router.id" in predicate

# All collection/invoice/payment reads must apply the same predicate before aggregation.
assert "const scopedWhere=[...where,...(adminScope?[]:[staffCustomerScopeSql])]" in route
assert "const scopedArgs=[...args,...scopeArgs]" in route
assert route.count("$" + "{clause}") == 4, "count, page rows, totals, method totals"
assert "const dueStatement=" in route and '" AND "+staffCustomerScopeSql' in route
assert "const invoicesStatement=" in route and "invoicesStatement.bind(...scopeArgs)" in route
assert "bind(initialCustomerId,...scopeArgs)" in route
assert "staffStatement.bind(...scopeArgs)" in route and "zonesStatement.bind(...scopeArgs)" in route
assert "const scopeArgs=adminScope?[]:[session.staffId]" in route

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE customers(id INTEGER PRIMARY KEY, package_id INTEGER, mikrotik_router_id INTEGER, archived_at TEXT);
CREATE TABLE packages(id INTEGER PRIMARY KEY, mikrotik_router_id INTEGER);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY, branch_id INTEGER, pop_id INTEGER, is_active INTEGER);
CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
INSERT INTO packages VALUES(1,30),(2,10);
INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(20,2,200,1),(30,1,101,1),(40,1,101,0);
INSERT INTO staff_branch_scopes VALUES(7,1,NULL),(8,1,100),(9,2,200);
INSERT INTO customers VALUES(1,NULL,10,NULL),(2,NULL,20,NULL),(3,1,NULL,NULL),
 (4,NULL,NULL,NULL),(5,NULL,10,'2026-01-01'),(6,NULL,40,NULL),(7,2,0,NULL),
 (8,NULL,NULL,NULL),(9,NULL,NULL,NULL),(10,NULL,10,NULL),(11,NULL,NULL,NULL),(12,NULL,10,NULL);
INSERT INTO customer_network_devices VALUES(8,10,'active'),(9,10,'active'),(9,20,'active'),
 (10,20,'active'),(11,40,'retired'),(12,20,'retired');
""")
sql = "SELECT c.id FROM customers c WHERE " + predicate + " ORDER BY c.id"
def visible(staff):
    return [row[0] for row in db.execute(sql,(staff,)).fetchall()]

assert visible(7) == [1,3,7,8,12], visible(7)
assert visible(8) == [1,7,8,12], visible(8)
assert visible(9) == [2], visible(9)
assert visible(10) == [], visible(10)
assert visible(0) == [], visible(0)
print("PASS: collection row/aggregate scope wiring and isolated Branch/POP, unmapped and archive predicates")

# Dashboard expiry KPI must use the SAME verified customer/Branch/POP mapping as
# Daily Collection; never serialize a company-wide count to branch-limited staff.
dashboard = Path("app/routes/_index.tsx").read_text("utf8")
assert 'import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";' in dashboard
assert 'const expiryAdmin=session?.role==="admin"||session?.role==="super_admin";' in dashboard
assert 'const expiryScope=expiryAdmin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;' in dashboard
assert '${expiryScope}' in dashboard
assert '...(expiryAdmin?[]:[session?.staffId??0])' in dashboard
db.executescript("""
ALTER TABLE customers ADD COLUMN expire_date TEXT;
ALTER TABLE customers ADD COLUMN status TEXT;
ALTER TABLE customers ADD COLUMN protocol_type TEXT;
ALTER TABLE customers ADD COLUMN is_vip INTEGER DEFAULT 0;
UPDATE customers SET expire_date='2026-11-23',status='active',protocol_type='pppoe';
UPDATE customers SET is_vip=1 WHERE id=3;
UPDATE customers SET protocol_type='ipoe' WHERE id=7;
UPDATE customers SET expire_date='2026-11-26' WHERE id=12;
""")
expiry_sql = """SELECT c.id FROM customers c
 WHERE c.archived_at IS NULL AND lower(trim(coalesce(c.status,'')))='active'
 AND lower(trim(coalesce(c.protocol_type,'')))='pppoe' AND coalesce(c.is_vip,0)=0
 AND substr(coalesce(c.expire_date,''),1,10) BETWEEN ? AND ?
 AND """ + predicate + " ORDER BY c.id"
def expiry(staff):
    return [row[0] for row in db.execute(expiry_sql,("2026-11-22","2026-11-25",staff))]
assert expiry(7)==[1,8], expiry(7)
assert expiry(8)==[1,8], expiry(8)
assert expiry(9)==[2], expiry(9)
assert expiry(10)==[], expiry(10)
print("PASS: dashboard expiry read uses branch/POP scope and excludes VIP/unmapped/archived/other branches")
