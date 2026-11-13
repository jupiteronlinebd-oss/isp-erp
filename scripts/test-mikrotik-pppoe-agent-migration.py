#!/usr/bin/env python3
"""Isolated schema and record-preservation test for the separate PPPoE agent registry."""
import pathlib
import sqlite3

ROOT = pathlib.Path(__file__).resolve().parents[1]
migration = (ROOT / "migrations" / "0120_mikrotik_pppoe_agents.sql").read_text()
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE erp_mikrotik_routers (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE customers (id INTEGER PRIMARY KEY, username TEXT);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER, amount INTEGER);
CREATE TABLE network_ingest_credentials (router_id INTEGER PRIMARY KEY, token_hash TEXT);
CREATE TABLE network_ingest_routers (id INTEGER PRIMARY KEY, name TEXT, mikrotik_router_id INTEGER);
INSERT INTO staff VALUES(1,'admin');
INSERT INTO erp_mikrotik_routers VALUES(7,'JOS-R5');
INSERT INTO erp_mikrotik_routers VALUES(8,'Second');
INSERT INTO network_ingest_routers VALUES(7,'JOS-R5',NULL);
INSERT INTO network_ingest_routers VALUES(8,'Backup',NULL);
INSERT INTO customers VALUES(13,'test.pppoe');
INSERT INTO invoices VALUES(3,13,700);
INSERT INTO network_ingest_credentials VALUES(21,'telemetry-hash-that-must-not-change');
""")
before = [db.execute(f"SELECT * FROM {name}").fetchall()
          for name in ("staff", "erp_mikrotik_routers", "network_ingest_routers", "customers", "invoices", "network_ingest_credentials")]
db.executescript(migration)
db.executescript(migration)  # Migration must be safe to apply twice in isolation.
after = [db.execute(f"SELECT * FROM {name}").fetchall()
         for name in ("staff", "erp_mikrotik_routers", "network_ingest_routers", "customers", "invoices", "network_ingest_credentials")]
assert before == after, "Agent migration changed production-like existing data."
keyhash = "a" * 64
db.execute("INSERT INTO mikrotik_pppoe_agents(router_id,webhook_name,token_hash,created_by_staff_id) VALUES(?,?,?,?)",
           (7, "JOS-ERP", keyhash, 1))
assert db.execute("SELECT webhook_name,token_hash FROM mikrotik_pppoe_agents WHERE router_id=7").fetchone() == ("JOS-ERP", keyhash)
for args in [(7,"duplicate",keyhash,1),(999,"missing",keyhash,1),(8,"invalid","short",1)]:
    try:
        db.execute("INSERT INTO mikrotik_pppoe_agents(router_id,webhook_name,token_hash,created_by_staff_id) VALUES(?,?,?,?)", args)
    except sqlite3.IntegrityError:
        continue
    raise AssertionError("Agent row unexpectedly accepted duplicate, invalid FK, or invalid hash.")
assert "network_ingest_credentials" not in migration
assert "REFERENCES network_ingest_routers(id)" in migration
assert "DROP TABLE" not in migration.upper()
print("PPPoE Agent migration isolation, FK, token-hash length and preservation PASS")
