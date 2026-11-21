#!/usr/bin/env python3
"""Isolated SQLite regression for POP finance read/write scope; no production D1."""
from pathlib import Path
import sqlite3

route = Path(__file__).resolve().parents[1] / "app/routes/pop.$section.tsx"
source = route.read_text(encoding="utf-8")
financial_scope_sql = (
    "SELECT id FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? "
    "AND (pop_id IS NULL OR pop_id=?) LIMIT 1"
)
if financial_scope_sql not in source:
    raise SystemExit("FAIL: POP finance pre-write scope guard missing or changed")

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE branches(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE pops(id INTEGER PRIMARY KEY, branch_id INTEGER);
CREATE TABLE staff_branch_scopes(id INTEGER PRIMARY KEY, staff_id INTEGER, branch_id INTEGER, pop_id INTEGER);
CREATE TABLE client_pgw_payments(id INTEGER PRIMARY KEY, pop_id INTEGER, amount REAL);
INSERT INTO branches VALUES(10,'North'),(20,'South');
INSERT INTO pops VALUES(1,10),(2,10),(3,20),(4,NULL);
INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id) VALUES(100,10,1),(200,10,NULL),(300,20,NULL);
""")

def may_write_finance(staff_id, pop_id):
    pop = db.execute("SELECT branch_id FROM pops WHERE id=?", (pop_id,)).fetchone()
    if not pop or pop[0] is None:
        return False
    return db.execute(financial_scope_sql, (staff_id, pop[0], pop_id)).fetchone() is not None

def attempt_payment(staff_id, pop_id, allowed):
    before = db.execute("SELECT count(*) FROM client_pgw_payments").fetchone()[0]
    if may_write_finance(staff_id, pop_id):
        db.execute("INSERT INTO client_pgw_payments(pop_id,amount) VALUES(?,100)", (pop_id,))
    after = db.execute("SELECT count(*) FROM client_pgw_payments").fetchone()[0]
    assert (after == before + 1) == allowed, (staff_id, pop_id, after, allowed)

attempt_payment(100, 1, True)    # exact POP assignment
attempt_payment(100, 2, False)   # another POP in the same branch
attempt_payment(100, 3, False)   # another branch
attempt_payment(100, 4, False)   # unassigned POP
attempt_payment(200, 1, True)    # branch-wide assignment
attempt_payment(200, 2, True)
attempt_payment(200, 3, False)
attempt_payment(300, 3, True)
attempt_payment(999, 1, False)   # no scope
db.execute("DELETE FROM staff_branch_scopes WHERE staff_id=100")
attempt_payment(100, 1, False)   # revoked scope

print("PASS: POP finance writes deny cross-POP/branch, unassigned and revoked staff")
