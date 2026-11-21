"""Additive, repeatable schema checks for persisted Router Agent state."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
sql = (ROOT / "migrations" / "0143_mikrotik_service_state.sql").read_text(encoding="utf-8")
lower = sql.lower()
for forbidden in ("drop table", "truncate table", "delete from", "update customers", "update invoices", "update payments"):
    assert forbidden not in lower, forbidden
assert lower.count("create table if not exists") == 3

db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT NOT NULL,status TEXT NOT NULL);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT NOT NULL);
INSERT INTO customers VALUES(1,'Existing subscriber','active');
INSERT INTO erp_mikrotik_routers VALUES(7,'JOS-R5');
""")
before = db.execute("SELECT * FROM customers").fetchall()
db.executescript(sql)
db.executescript(sql)
assert db.execute("SELECT * FROM customers").fetchall() == before

expected = {
    "customer_mikrotik_service_desired": {
        "customer_id", "desired_enabled", "target_router_id", "requested_by_staff_id", "requested_at",
        "sync_status", "last_attempt_at", "last_synced_at", "last_router_reachable", "last_error", "manual_override",
    },
    "customer_mikrotik_service_state": {
        "customer_id", "router_id", "pppoe_username", "service_enabled", "updated_by_staff_id", "updated_at",
    },
    "customer_mikrotik_agent_state": {
        "customer_id", "router_id", "profile_name", "service_enabled", "connection_status", "last_checked_at", "last_command_id",
    },
}
for table, columns in expected.items():
    actual = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
    assert columns <= actual, (table, columns - actual)

db.execute("""INSERT INTO customer_mikrotik_service_desired
    (customer_id,desired_enabled,target_router_id,sync_status,manual_override)
    VALUES(1,0,7,'pending',0)""")
db.execute("""INSERT INTO customer_mikrotik_service_state
    (customer_id,router_id,pppoe_username,service_enabled) VALUES(1,7,'client-1',0)""")
db.execute("""INSERT INTO customer_mikrotik_agent_state
    (customer_id,router_id,profile_name,service_enabled,connection_status,last_checked_at,last_command_id)
    VALUES(1,7,'basic',0,'offline',datetime('now'),42)""")
assert db.execute("SELECT desired_enabled,sync_status,manual_override FROM customer_mikrotik_service_desired").fetchone() == (0,"pending",0)
assert db.execute("SELECT router_id,pppoe_username,service_enabled FROM customer_mikrotik_service_state").fetchone() == (7,"client-1",0)
assert db.execute("SELECT profile_name,connection_status,last_command_id FROM customer_mikrotik_agent_state").fetchone() == ("basic","offline",42)

for statement in (
    "INSERT INTO customer_mikrotik_service_desired(customer_id,desired_enabled) VALUES(1,2)",
    "INSERT INTO customer_mikrotik_agent_state(customer_id,router_id,profile_name,service_enabled,connection_status,last_checked_at) VALUES(2,7,'basic',0,'unknown','now')",
):
    try:
        db.execute(statement)
        raise AssertionError("Invalid service state was accepted")
    except sqlite3.IntegrityError:
        pass

assert "customer_mikrotik_service_desired" in (ROOT / "workers" / "lib" / "mikrotik-agent.ts").read_text(encoding="utf-8")
assert "customer_mikrotik_agent_state" in (ROOT / "app" / "routes" / "customers.$customerId.tsx").read_text(encoding="utf-8")
db.close()
print("PASS: Router Agent desired/observed service-state schema, constraints, repeatability and customer-data preservation")
