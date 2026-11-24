"""Non-destructive Router Discovery / Switch SNMP FIFO migration tests.
No Cloudflare, routers or production data are touched.
"""
from pathlib import Path
import sqlite3
root=Path(__file__).resolve().parents[1]
db=sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(1,'JOS-R5');
 INSERT INTO network_devices VALUES(1,'Existing OLT'),(2,'Existing Switch');
""")
before_devices=db.execute("SELECT * FROM network_devices ORDER BY id").fetchall()
before_routers=db.execute("SELECT * FROM erp_mikrotik_routers ORDER BY id").fetchall()
for name in ("0126_network_discovery_crud.sql","0127_switch_snmp_ports.sql","0128_switch_snmp_fifo_ring_buffer.sql"):
    sql=(root/"migrations"/name).read_text("utf8")
    assert "DROP TABLE" not in sql and "DELETE FROM network_devices" not in sql
    assert "DELETE FROM erp_mikrotik_routers" not in sql
    db.executescript(sql)
assert db.execute("SELECT * FROM network_devices ORDER BY id").fetchall()==before_devices
assert db.execute("SELECT * FROM erp_mikrotik_routers ORDER BY id").fetchall()==before_routers
db.execute("INSERT INTO switch_snmp_ports_latest(device_id,if_index,if_name,status,source_timestamp) VALUES(2,1,'10GE1/0/1','up','2026-11-16T09:00:00.000Z')")
db.execute("UPDATE switch_snmp_fifo_state SET max_samples=100 WHERE id=1")
for i in range(130):
    ts=f"2026-11-16T09:{i//60:02}:{i%60:02}.000Z"
    db.execute("INSERT INTO switch_snmp_traffic_samples(device_id,if_index,source_timestamp) VALUES(2,1,?)",(ts,))
total,oldest,latest=db.execute("SELECT COUNT(*),MIN(source_timestamp),MAX(source_timestamp) FROM switch_snmp_traffic_samples").fetchone()
assert total==100 and oldest=="2026-11-16T09:00:30.000Z" and latest=="2026-11-16T09:02:09.000Z"
assert db.execute("SELECT sample_count FROM switch_snmp_fifo_state WHERE id=1").fetchone()[0]==100
assert db.execute("SELECT if_name,status FROM switch_snmp_ports_latest").fetchone()==("10GE1/0/1","up")
assert db.execute("SELECT * FROM network_devices ORDER BY id").fetchall()==before_devices
db.execute("DELETE FROM switch_snmp_traffic_samples WHERE if_index=1 AND source_timestamp=?",(latest,))
assert db.execute("SELECT sample_count FROM switch_snmp_fifo_state WHERE id=1").fetchone()[0]==99
# Guard is permitted to prune only the isolated switch traffic ring,
# and uses actual Cloudflare D1 file_size instead of an invented DB estimate.
guard=(root/"scripts"/"d1-switch-fifo-size-guard.mjs").read_text("utf8")
assert "file_size" in guard and "400_000_000" in guard
assert "DELETE FROM switch_snmp_traffic_samples" in guard
for table in ("customers","invoices","payments","network_devices","erp_mikrotik_routers","switch_snmp_ports_latest"):
    assert ("DELETE FROM "+table) not in guard, table
collector=(root/"scripts"/"switch-snmp-readonly-collector.mjs").read_text("utf8")
# Counter64 decoding now lives in the shared SNMP helper. Verify the
# actual implementation and the collector wiring, not a removed duplicate.
delivery=(root/"scripts"/"snmp-collector-delivery.mjs").read_text("utf8")
assert "readBigUInt64BE()" in delivery and "snmp.Version2c" in delivery
assert "openSwitchSnmpSession" in collector and "snmp.createV3Session" in delivery
assert "parseSnmpCounter64" in delivery and "const counter64=parseSnmpCounter64;" in collector
for source in (collector,delivery):
    assert "session.set(" not in source.lower() and "snmp.set(" not in source.lower()
worker=(root/"workers"/"app.ts").read_text("utf8")
assert "source_timestamp<datetime('now','-7 days')" not in worker
# Guard against future-dated SNMP snapshots being presented as fresh or as the
# latest trustworthy observation. This is a source contract check, not a live poll.
switch_view=(root/"app"/"routes"/"network-switch-details.tsx").read_text("utf8")
assert "age>=0&&age<5*60*1000" in switch_view
assert "filter(t=>{const age=Date.now()-Date.parse(t);return Number.isFinite(age)&&age>=0;})" in switch_view
assert "future-dated port sample(s) excluded" in switch_view
print("PASS: 0126/0127/0128 are additive; FIFO removes oldest only; latest status, routers and OLT remain")
