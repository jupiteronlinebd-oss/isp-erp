#!/usr/bin/env python3
"""Isolated SQLite regression for POP status scope; never connects to production D1."""
import pathlib
import re
import sqlite3

route = pathlib.Path(__file__).resolve().parents[1] / "app/routes/pop.$section.tsx"
source = route.read_text(encoding="utf-8")
match = re.search(r'"(UPDATE pops SET status=\\?,updated_at=datetime\\(\\'now\\'\\) WHERE id=\\? AND EXISTS \\(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=\\? AND sc.branch_id=pops.branch_id AND \\(sc.pop_id IS NULL OR sc.pop_id=pops.id\\)\\))"', source)
if not match:
    raise SystemExit("FAIL: scoped status UPDATE predicate missing or changed; review SQL")
sql = match.group(1)
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE pops(id INTEGER PRIMARY KEY, branch_id INTEGER, status TEXT, updated_at TEXT);
CREATE TABLE staff_branch_scopes(staff_id INTEGER, branch_id INTEGER, pop_id INTEGER);
INSERT INTO pops(id,branch_id,status) VALUES(1,10,'active'),(2,10,'active'),(3,20,'active'),(4,NULL,'active');
INSERT INTO staff_branch_scopes VALUES(100,10,1),(200,10,NULL),(300,20,NULL);
""")
def attempt(staff, pop, allowed):
    before = db.execute("SELECT status FROM pops WHERE id=?", (pop,)).fetchone()[0]
    result = db.execute(sql, ("inactive", pop, staff))
    assert (result.rowcount == 1) == allowed, (staff, pop, result.rowcount, allowed)
    after = db.execute("SELECT status FROM pops WHERE id=?", (pop,)).fetchone()[0]
    assert after == ("inactive" if allowed else before), (staff, pop, after)
    db.execute("UPDATE pops SET status='active' WHERE id=?", (pop,))
attempt(100, 1, True)
attempt(100, 2, False)
attempt(100, 3, False)
attempt(100, 4, False)
attempt(200, 1, True)
attempt(200, 2, True)
attempt(200, 3, False)
attempt(300, 3, True)
attempt(999, 1, False)
db.execute("DELETE FROM staff_branch_scopes WHERE staff_id=100")
attempt(100, 1, False)
print("PASS: scoped POP status SQL denies cross-POP/branch, unassigned and revoked staff")
