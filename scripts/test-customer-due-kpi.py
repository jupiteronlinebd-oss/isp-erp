#!/usr/bin/env python3
"""Regression test for the customer-list due KPI SQL (no production DB access)."""
from pathlib import Path
import re
import sqlite3

source = Path("app/routes/customers._index.tsx").read_text()
match = re.search(r'db\.prepare\(`(SELECT COUNT\(DISTINCT c\.id\) AS n.*?)`\)\.bind\(\.\.\.scopeArgs\)\.first<any>\(\)', source, re.S)
assert match, "Customer due KPI must use distinct invoice-based customer counting"
# This fixture tests the invoice balance calculation with the authenticated
# administrator's empty scope. Staff scope is exercised in test-staff-api-scope.
query = match.group(1).replace("${scopeSql}", "")
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE customers (id INTEGER PRIMARY KEY, archived_at TEXT);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER, archived_at TEXT, status TEXT, amount REAL);
CREATE TABLE payments (id INTEGER PRIMARY KEY, invoice_id INTEGER, amount REAL, discount_amount REAL, payment_status TEXT);
INSERT INTO customers VALUES (1,NULL),(2,NULL),(3,'archived'),(4,NULL);
INSERT INTO invoices VALUES
 (10,1,NULL,'unpaid',100),(11,1,NULL,'partial',200),
 (12,2,NULL,'unpaid',100),(13,3,NULL,'overdue',90),
 (14,4,NULL,'paid',80);
INSERT INTO payments VALUES
 (1,10,100,0,'completed'),
 (2,11,50,0,'completed'),
 (3,11,150,0,'pending'),
 (4,12,70,30,'completed');
""")
assert db.execute(query).fetchone()[0] == 1, "Only customer 1 has verified outstanding invoices"
# NULL discount is valid in legacy payment records; the amount must still count.
db.execute("UPDATE payments SET discount_amount=NULL WHERE id=2")
assert db.execute(query).fetchone()[0] == 1, "NULL discount must not erase a completed payment"
db.execute("INSERT INTO payments VALUES (5,11,150,0,'completed')")
assert db.execute(query).fetchone()[0] == 0, "Fully settled invoices must not count as due"
print("Customer due KPI SQL regression passed")
