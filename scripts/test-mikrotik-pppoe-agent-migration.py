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


# Review-time invariants for the actual server, installer, UI and routing source.
agent = (ROOT / "app" / "lib" / "pppoe-agent.server.ts").read_text()
installer = (ROOT / "app" / "lib" / "mikrotik-pppoe-agent-template.ts").read_text()
panel = (ROOT / "app" / "components" / "MikrotikPppoeAgentSetup.tsx").read_text()
worker = (ROOT / "workers" / "app.ts").read_text()
for marker in (
    'JOIN network_ingest_routers ir ON ir.id=a.router_id AND ir.is_active=1',
    'SELECT ir.id,ir.is_active,ir.mikrotik_router_id',
    'const token=newKey(),tokenHash=await hash(token)',
    'await hash(match[1])',
    'if(!row||!safeEqual(',
    'if(!isSameOrigin(request))',
    'mapping_required:true,read_only:true',
    'if(row.linked_inventory_router_id==null)',
    'pullConnectionCommands(env.DB,Number(row.telemetry_router_id))',
    'acknowledgeConnectionCommand(env.DB,Number(row.telemetry_router_id),body)',
    '"network.mikrotik.manage"',
):
    assert marker in agent, f"Missing agent authorization/mapping guard: {marker}"
assert 'UPDATE network_ingest_credentials' not in agent
assert 'INSERT INTO network_ingest_credentials' not in agent
for marker in (
    'name="JOS-ERP"', 'const agentScriptName = "jupiterbd-erp-pppoe-agent"',
    'Existing JOS-ERP / JupiterBD PPPoE agent detected: NOT overwritten',
    'check-certificate=yes',
):
    assert marker in installer, f"Missing installer safety check: {marker}"
assert '/system scheduler add' not in installer, "Agent installer must not add a scheduler"
assert '/system script set' not in installer, "Agent installer must not overwrite script"
assert 'PPPOE_AGENT_SCHEDULER_HOOK' in panel
assert 'Generate Agent Key' in panel and 'Rotate Agent Key' in panel
assert 'Copy Terminal Installer' in panel
assert 'existing_ingest_router_id:agent.router_id' in panel
assert 'mikrotik_router_id:Number(inventoryId)' in panel
assert '/api/mikrotik/pppoe-agents' in worker
assert 'handlePppoeAgentWebhook(request,env' in worker
assert 'handlePppoeAgentSetup(request,env' in worker
print("PPPoE Agent code guards: hashed separate key, CGNAT identity, mapping, TLS, no script overwrite or scheduler PASS")


# Router-registration UI regressions: ensure HTTPS/CGNAT can be added from MikroTik Server.
server_page = (ROOT / "app" / "routes" / "module-placeholder.tsx").read_text()
assert '<MikrotikPppoeAgentSetup routers={savedRouters} canManage={canManage}/>' in server_page
assert 'Add / Register MikroTik Router (API-SSL)' in server_page
assert 'Add HTTPS / CGNAT Telemetry Router' in panel
assert 'Add HTTPS Router' in panel
assert '"/api/network-ingest/routers"' in panel, "Must reuse the existing registration API"
assert 'method:"POST"' in panel and 'credentials:"same-origin"' in panel
assert 'addInventoryRouterId?Number(addInventoryRouterId):null' in panel
assert 'j.already_registered' in panel, "Selecting existing inventory router must never rotate keys"
assert 'setSelected(String(id))' in panel, "New HTTPS router must be selected for PPPoE setup"
assert "network-ingest/credentials" not in panel, "Adding a router must never create/rotate a telemetry credential"
assert 'An active HTTPS router with this name already exists' in worker
assert 'lower(trim(name))=lower(?)' in worker
assert 'network_ingest_routers' in worker
print("PASS: MikroTik Server Add HTTPS router UI, existing API, safe duplicate handling, no implicit token rotation")

# Safe-router archive UI: never delete any router, customer package mapping or telemetry credential.
page=(ROOT / "app" / "routes" / "module-placeholder.tsx").read_text(encoding="utf-8")
assert 'Remove (Archive)' in page
assert 'changeRouterArchive' in page
assert 'value={router.is_active?"archive":"restore"}' in page
assert 'value="delete"' not in page
assert 'Remove (Archive)' in panel and 'Restore' in panel
assert 'changeHttpsArchive' in panel
assert 'operation:op,router_id:id' in panel
assert 't.is_active?"archive":"restore"' in panel
assert 'row.mikrotik_router_id!=null||row.last_seen_at||token||agent' in worker
assert 'customer packages, network devices or HTTPS telemetry' in worker
assert '"UPDATE packages SET mikrotik_router_id=NULL' not in worker
assert '"DELETE FROM erp_mikrotik_routers WHERE id=?' not in worker
assert 'if(op==="delete")return Response.json({success:false' in worker
assert 'mikrotik.https_router.archived' in worker and 'mikrotik.https_router.restored' in worker
assert 'mikrotik.router.archived' in worker and 'mikrotik.router.restored' in worker
assert 'r.is_active' in agent and 'ORDER BY r.is_active DESC,r.name' in agent
print("PASS: API-SSL and HTTPS router reversible Remove/Restore, connected-router guards, no destructive delete or token rotation")
