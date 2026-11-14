import sqlite3
from pathlib import Path

db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE customers(id INTEGER PRIMARY KEY);
CREATE TABLE inventory_items(id INTEGER PRIMARY KEY);
""")

migrations = [
    "migrations/2026-11-10-jos-inventory-foundation.sql",
    "migrations/2026-11-10-jos-inventory-branch-rbac.sql",
]
for migration in migrations:
    db.executescript(Path(migration).read_text(encoding="utf-8"))
for migration in migrations:
    db.executescript(Path(migration).read_text(encoding="utf-8"))

expected = {
    "jos_inventory_categories",
    "jos_inventory_serial_units",
    "jos_inventory_stock_ledger",
    "jos_inventory_branches",
    "jos_inventory_staff_branches",
    "jos_inventory_branch_stock",
    "jos_inventory_transfers",
    "jos_inventory_transfer_lines",
    "jos_inventory_role_permissions",
    "jos_inventory_audit",
}
actual = {
    row[0]
    for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")
}
assert expected <= actual, expected - actual
assert db.execute("PRAGMA foreign_key_check").fetchall() == []
print("Inventory additive migrations passed twice in isolated SQLite")
