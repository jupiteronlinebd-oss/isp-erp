"""Fail-closed read-scope regression for Daily Collection, no production DB access."""
from pathlib import Path
import re
import sqlite3

route = Path("app/routes/daily-collection.tsx").read_text("utf8")
match = re.search(r"const staffCustomerScopeSql=\x60(EXISTS\(.*?\))\x60;", route, re.S)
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
