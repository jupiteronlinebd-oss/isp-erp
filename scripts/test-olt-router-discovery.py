"""Read-only OLT router discovery migration and trust-boundary regression checks."""
from pathlib import Path
import sqlite3

ROOT=Path(__file__).resolve().parents[1]
sql=(ROOT/"migrations/0124_olt_router_discovery.sql").read_text(encoding="utf-8")
db=sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE network_devices(id INTEGER PRIMARY KEY, name TEXT);
INSERT INTO erp_mikrotik_routers VALUES(1,'JOS-R5');
INSERT INTO network_devices VALUES(2,'VSOL OLT');
""")
db.executescript(sql)
db.execute("""INSERT INTO olt_router_observations(router_id,neighbor_key,device_id,management_ip,match_basis)
VALUES(1,'mac:AA:BB:CC:DD:EE:FF@ether2',2,'192.168.20.5','management_ip')""")
db.execute("""INSERT INTO olt_router_discovery_runs(router_id,last_neighbor_count) VALUES(1,1)""")
assert db.execute("SELECT router_id,device_id,match_basis FROM olt_router_observations").fetchone()==(1,2,"management_ip")
assert db.execute("SELECT last_neighbor_count FROM olt_router_discovery_runs").fetchone()==(1,)
db.execute("DELETE FROM network_devices WHERE id=2")
# Deleting an inventory device must retain its observation for audit but unbind the ID.
assert db.execute("SELECT device_id FROM olt_router_observations").fetchone()==(None,)
db.close()

agent=(ROOT/"app/lib/mikrotik-router-agent-installer.ts").read_text(encoding="utf-8")
handler=(ROOT/"workers/lib/mikrotik-agent.ts").read_text(encoding="utf-8")
discovery=(ROOT/"app/lib/olt-router-discovery.server.ts").read_text(encoding="utf-8")
page=(ROOT/"app/routes/network-olt-router-discovery.tsx").read_text(encoding="utf-8")
assert "/ip neighbor print as-value" in agent
assert "olt_neighbors" in agent and "agent_version" in agent
assert "recordRouterOltNeighbors(env.DB,identity.routerId,body.olt_neighbors)" in handler
assert "Array.isArray(raw)" in discovery and "raw.length>128" in discovery
assert "last_received_at" in discovery and "5*60*1000" in discovery
assert all(statement not in discovery.upper() for statement in (
    "INSERT INTO NETWORK_INGEST_DEVICE_MAP",
    "UPDATE NETWORK_INGEST_DEVICE_MAP",
    "DELETE FROM NETWORK_INGEST_DEVICE_MAP",
))
assert "routerId" in discovery and "inSameScope" in discovery
assert "network.olt.view" in page and "staff_branch_scopes" in page
assert "customer_network_devices" in page and "cn.olt_name" in page
assert "COUNT(DISTINCT c.id)" in page and "GROUP_CONCAT(DISTINCT l.source)" in page
assert "agent_version" in page and "1.18" in page
assert "noMapping" in page and "noIp" in page
assert "ON CONFLICT" not in page and "UPDATE network_ingest_device_map" not in page
print("OLT Router discovery isolated migration + trust boundary checks passed")
