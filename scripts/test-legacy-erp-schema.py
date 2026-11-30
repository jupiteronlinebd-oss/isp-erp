"""Exercise the legacy schema planner and customer-device audit in an isolated ERP database."""
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as temp:
    target = Path(temp) / "tenant.sqlite"
    db = sqlite3.connect(target)
    db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE customers(id INTEGER PRIMARY KEY);
        CREATE TABLE branches(id INTEGER PRIMARY KEY,access_level TEXT NOT NULL DEFAULT 'full' CHECK(access_level IN ('read','write','full')));
        CREATE TABLE pops(id INTEGER PRIMARY KEY);
        CREATE TABLE staff(id INTEGER PRIMARY KEY);
        CREATE TABLE staff_branch_scopes(staff_id INTEGER);
        CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY);
        CREATE TABLE network_devices(id INTEGER PRIMARY KEY);
        CREATE TABLE d1_migrations(name TEXT UNIQUE);
        CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE, mac_address TEXT,connection_source TEXT NOT NULL);
        INSERT INTO customers(id) VALUES(1),(2);
        INSERT INTO staff_branch_scopes VALUES(7);
        INSERT INTO branches(id) VALUES(1);
    """)
    def prepare(mode):
        return subprocess.run([sys.executable, str(ROOT/"scripts/white-label-release-schema.py"), mode,
                               "--local-fixture", str(target)], check=True, capture_output=True, text=True).stdout
    prepare("apply-legacy")
    assert "0 additive" in prepare("check-legacy")
    prepare("apply-legacy")
    assert db.execute("SELECT access_level FROM branches").fetchone()==("full",)
    assert db.execute("SELECT access_level FROM staff_branch_scopes").fetchone()==("read",)
    db.executescript("""
        INSERT INTO customer_network_devices VALUES(7,1,'01','manual');
        UPDATE customer_network_devices SET mac_address='02' WHERE id=7;
        UPDATE customer_network_devices SET mac_address='02' WHERE id=7;
        UPDATE customer_network_devices SET customer_id=2,mac_address='03' WHERE id=7;
        DELETE FROM customer_network_devices WHERE id=7;
    """)
    assert db.execute("SELECT customer_id,event_type,old_mac_address,new_mac_address FROM customer_connected_device_history ORDER BY id").fetchall()==[
        (1,"added",None,"01"),(1,"mac_changed","01","02"),(1,"removed","02",None),(2,"added",None,"03"),(2,"removed","03",None)]
    db.execute("DELETE FROM customers WHERE id=1")
    assert db.execute("SELECT count(*) FROM customer_connected_device_history WHERE customer_id=1").fetchone()==(0,)
    db.close()
print("PASS legacy D1 preparation, existing access levels, retries and customer-specific device history.")

