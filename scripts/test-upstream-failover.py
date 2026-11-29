from pathlib import Path
import importlib.util
import datetime
import sqlite3

root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("upstream",root/"tools/upstream-failover/agent.py")
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
cfg={"primary":{"id":"*1","gateway":"g1","comment":"alpha","distance":1},"backup":{"id":"*2","gateway":"g2","comment":"beta","distance":3},"table":"example","destination":"0.0.0.0/0","shift_distance":7}
routes={r["id"]:{".id":r["id"],"gateway":r["gateway"],"comment":r["comment"],"distance":str(r["distance"]),"routing-table":"example","dst-address":"0.0.0.0/0","dynamic":"false","disabled":"false"} for r in (cfg["primary"],cfg["backup"])}
def write(key,n): routes[key]["distance"]=str(n)
assert module.apply(cfg,"backup",False,routes.get,write)==("held",False)
assert routes["*1"]["distance"]=="1"
assert module.apply(cfg,"backup",True,routes.get,write)==("backup",True)
assert module.apply(cfg,"backup",True,routes.get,write)==("backup",False)
assert module.apply(cfg,"primary",True,routes.get,write)==("primary",True)
routes["*2"]["comment"]="other"
try: module.apply(cfg,"backup",True,routes.get,write)
except ValueError: pass
else: raise AssertionError("Manual route change must stop writes")
record={}
now=1700000000
def sample(t):
    stamp=datetime.datetime.fromtimestamp(t,datetime.timezone.utc).isoformat()
    return {"primary_stamp":stamp,"backup_stamp":stamp,"desired":"backup","revision":1}
assert not module.qualify(record,sample(now),now)
assert not module.qualify(record,sample(now),now+10)
assert not module.qualify(record,sample(now+30),now+30)
assert module.qualify(record,sample(now+60),now+60)
assert not module.qualify(record,sample(now),now+300)
db=sqlite3.connect(":memory:")
db.executescript("CREATE TABLE network_devices(id INTEGER PRIMARY KEY); CREATE TABLE staff(id INTEGER PRIMARY KEY);")
db.executescript((root/"migrations/2026-11-30-upstream-failover.sql").read_text())
for tenant in ("one","two"):
    db.execute("INSERT INTO upstream_failover_rules(tenant_id,rule_key,label,primary_device,primary_if,backup_device,backup_if,updated_by) VALUES(?,'cdn','CDN',1,2,3,4,9)",(tenant,))
assert db.execute("SELECT sum(enabled),count(*) FROM upstream_failover_rules").fetchone()==(0,2)
print("Upstream rule isolation, bounded shifts, duplicate observations, readback and route-drift tests passed")
