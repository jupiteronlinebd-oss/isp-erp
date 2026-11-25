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
# A reinstallation onto an existing v1.17 script must upgrade the whole verified Agent,
# not only substitute the staged key as in the previous buggy installer.
assert agent.count("source=$newSource") == 4 and agent.count("sourceBlock,") == 2, "Both the new and existing script branches must receive v1.22 source"
assert "if ([:len $scriptIds]=1) do={" in agent
assert "source=$oldSource" in agent, "Previous source must remain recoverable on installer failure"
assert "Router Agent updated to 1.22" in agent and "Router Agent updated to 1.23" in agent
assert "Agent source verification failed; original script restored" in agent
assert "installedSource" in agent and "olt_neighbors" in agent
assert "Existing Router Agent script endpoint did not match" in agent
assert "More than one Router Agent scheduler found" in agent
assert "Existing Router Agent scheduler was left unchanged" in agent
assert "Router Agent token updated in its own script" not in agent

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
assert "agent_version" in page and "1.20" in page
assert "noMapping" in page and "noIp" in page
assert "ON CONFLICT" not in page and "UPDATE network_ingest_device_map" not in page
dashboard=(ROOT/"app/routes/network-olt-dashboard.tsx").read_text(encoding="utf-8")
assert "const directHits=address?permitted.filter" in discovery, "Prefer unique local IP evidence over a shared public management host"
assert 'endpoint=text.match' in discovery and 'Number(endpoint[2])>65535' in discovery, "Safely parse and validate management host:port"
assert "const sharedManagement=" in page and "Shared management host" in page
assert "noDirectNeighbors" in page and "agentReadyWithoutDiscovery" in page
assert "No PON or ONU inventory" in dashboard or "no PON or ONU inventory" in dashboard
assert 'olt.total?percentage+"%":"—"' in dashboard, "An empty ONU inventory must never be labeled 0% optical online"

print("OLT Router discovery isolated migration + trust boundary checks passed")
