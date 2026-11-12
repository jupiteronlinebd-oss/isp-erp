#!/usr/bin/env python3
"""Isolated SQLite regression for atomic scoped POP tariff/notice INSERTs."""
import pathlib
import sqlite3
source=(pathlib.Path(__file__).resolve().parents[1]/"app/routes/pop.$section.tsx").read_text()
sqls={
 "tariff":"INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,effective_to,status,notes) SELECT p.id,?,?,?,?,?,? FROM pops p WHERE p.id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))",
 "notice":"INSERT INTO pop_notices(pop_id,title,message,starts_at,ends_at,status) SELECT p.id,?,?,?,?,? FROM pops p WHERE p.id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))"
}
for sql in sqls.values():
 assert sql in source, "Scoped INSERT SQL missing or changed"
db=sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER);
CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
CREATE TABLE pop_tariffs(pop_id INTEGER,name TEXT,monthly_charge REAL,effective_from TEXT,effective_to TEXT,status TEXT,notes TEXT);
CREATE TABLE pop_notices(pop_id INTEGER,title TEXT,message TEXT,starts_at TEXT,ends_at TEXT,status TEXT);
INSERT INTO pops VALUES(1,10),(2,10),(3,20),(4,NULL);
INSERT INTO staff_branch_scopes VALUES(100,10,1),(200,10,NULL),(300,20,NULL);
""")
def attempt(kind,staff,pop,allowed):
 sql=sqls[kind]
 vals=("plan",100,None,None,"active",None,pop,staff) if kind=="tariff" else ("title","body",None,None,"draft",pop,staff)
 table="pop_tariffs" if kind=="tariff" else "pop_notices"
 before=db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
 changed=db.execute(sql,vals).rowcount
 assert (changed==1)==allowed,(kind,staff,pop,changed,allowed)
 assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]==before+int(allowed)
for kind in sqls:
 for staff,pop,allowed in [(100,1,True),(100,2,False),(100,3,False),(100,4,False),(200,2,True),(200,3,False),(300,3,True),(999,1,False)]:
  attempt(kind,staff,pop,allowed)
 db.execute("DELETE FROM staff_branch_scopes WHERE staff_id=100")
 attempt(kind,100,1,False)
 db.execute("INSERT INTO staff_branch_scopes VALUES(100,10,1)")
print("PASS: scoped tariff/notice inserts deny cross-POP, cross-branch, unassigned and revoked staff")
