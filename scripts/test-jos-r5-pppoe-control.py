#!/usr/bin/env python3
"""Read-only regression for JOS-R5 PPPoE client router mapping and Agent 1.18 ACK.

Runs isolated SQLite in memory. NEVER calls production or RouterOS.
"""
import re
import sqlite3
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
mapping=(ROOT/"app/lib/customer-connection.server.ts").read_text(encoding="utf-8")
worker=(ROOT/"workers/app.ts").read_text(encoding="utf-8")
agent=(ROOT/"workers/lib/mikrotik-agent.ts").read_text(encoding="utf-8")
control=(ROOT/"app/components/customer-connection-control.tsx").read_text(encoding="utf-8")
editor=(ROOT/"app/routes/customers.$customerId.edit.tsx").read_text(encoding="utf-8")
sql=(ROOT/"migrations/2026-11-13_customer_connection_queue.sql").read_text(encoding="utf-8")

# The explicit customer's router overrides the package default and must match
# the same COALESCE(customer, package) router used by the outbound agent.
assert "c.mikrotik_router_id AS customer_router_id" in mapping
assert "p.mikrotik_router_id AS package_router_id" in mapping
assert "customer.customer_router_id||customer.package_router_id||deviceId" in mapping
assert "deviceId&&Number(deviceId)!==Number(selected)" in mapping
assert "COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS mikrotik_router_id" in agent
assert "PPPoE router mapping missing or ambiguous" in worker
assert "Client Router Agent mapping does not match" in worker
assert "PPPoE username is not unique" in worker
assert "enqueueMikrotikAgentCommand(env.DB,mapping.router_id,customerId)" in worker

db=sqlite3.connect(":memory:")
db.executescript("""
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,package_id INTEGER,
   mikrotik_router_id INTEGER,archived_at TEXT,protocol_type TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 INSERT INTO packages VALUES(1,9),(2,5);
 INSERT INTO erp_mikrotik_routers VALUES(5,1),(9,1);
 INSERT INTO customers VALUES(1,'jos-ppp-test',1,5,NULL,'pppoe');
 INSERT INTO customers VALUES(2,'package-test',2,NULL,NULL,'pppoe');
 INSERT INTO customers VALUES(3,'not-mapped',NULL,NULL,NULL,'pppoe');
""")
query="""SELECT c.mikrotik_router_id AS customer_router_id,
  p.mikrotik_router_id AS package_router_id FROM customers c
  LEFT JOIN packages p ON p.id=c.package_id
  WHERE c.id=? AND c.archived_at IS NULL"""
def resolved(cid):
    c=db.execute(query,(cid,)).fetchone()
    if c is None:return None
    direct,package=c
    devices=[r[0] for r in db.execute(
        "SELECT DISTINCT router_id FROM customer_network_devices WHERE customer_id=? AND router_id IS NOT NULL AND status!='retired' LIMIT 2",(cid,))]
    if len(devices)>1:return None
    device=devices[0] if devices else None
    selected=direct or package or device
    if not selected or device and device!=selected:return None
    return selected

assert resolved(1)==5, "JOS-R5 direct client router must override package"
assert resolved(2)==5, "Package fallback must remain available"
assert resolved(3) is None, "Do not guess customer router from other online agents"
db.execute("INSERT INTO customer_network_devices VALUES(1,9,'online')")
assert resolved(1) is None, "Contradictory device mapping must fail closed"
db.execute("DELETE FROM customer_network_devices")
db.execute("INSERT INTO customer_network_devices VALUES(1,5,'online')")
assert resolved(1)==5

# Old Router Agent v1.18 returns true observed state but lacks control_version.
# The server must match exact username/state and a request strictly earlier
# than this command's claim. A newer operator request never inherits old ACK.
assert "versionlessAck" in agent
assert '!Object.prototype.hasOwnProperty.call(result, "control_version")' in agent
assert "datetime(requested_at)<datetime(?)" in agent
assert "control_version" in agent and "requested_pppoe_username" in agent

db.execute("CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER)")
db.executescript(sql)
db.execute("""INSERT INTO customer_connection_control(customer_id,desired_state,version,
 requested_pppoe_username,requested_at) VALUES(1,'off',1,'jos-ppp-test','2026-11-16 05:44:50')""")
compat="""SELECT version FROM customer_connection_control
 WHERE customer_id=? AND requested_pppoe_username=? AND desired_state=?
 AND datetime(requested_at)<datetime(?)
 AND sync_state IN ('pending','failed')"""
params=(1,'jos-ppp-test','off','2026-11-16 05:45:01')
assert db.execute(compat,params).fetchone()==(1,), "Agent 1.18 verified older OFF"
assert db.execute(compat,(1,'wrong-user','off','2026-11-16 05:45:01')).fetchone() is None
assert db.execute(compat,(1,'jos-ppp-test','on','2026-11-16 05:45:01')).fetchone() is None
db.execute("""UPDATE customer_connection_control SET version=2,desired_state='on',
 requested_at='2026-11-16 05:45:05' WHERE customer_id=1""")
assert db.execute(compat,params).fetchone() is None, "Old OFF must not confirm new ON"
assert db.execute(compat,(1,'jos-ppp-test','on','2026-11-16 05:45:05')).fetchone() is None, "Same-second ACK must fail closed"
assert db.execute(compat,(1,'jos-ppp-test','on','2026-11-16 05:45:06')).fetchone()==(2,)

assert "Retry Sync" in control and "agent.command_error" in control
assert 'name="mikrotik_router_id"' in editor, "Staff should be able to map a verified client to JOS-R5"
assert 'changes.mikrotik_router_id={from:current.mikrotik_router_id??null,to:nextRouterId}' in editor
assert 'deviceRouter&&effectiveRouter&&Number(deviceRouter)!==Number(effectiveRouter)' in editor
assert 'sameExistingSecret' in editor, "Editing mapping must not rotate the existing PPPoE password"
assert 'network.mikrotik.manage' in editor, "Router assignment must require network permission"
assert "loaded&&mapped&&unique" in control
# Invoice/payment queries are permitted only for read-only auto-off eligibility.
# Confirm the router agent never mutates any financial table.
assert not re.search(
    r"\b(?:UPDATE|INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|REPLACE\s+INTO)\s+(?:invoices|payments)\b",
    agent, flags=re.IGNORECASE,
), "Router Agent must never mutate financial records"
print("PASS: JOS-R5 direct router mapping, legacy 1.18 ACK, stale-request protection, safe retry")
