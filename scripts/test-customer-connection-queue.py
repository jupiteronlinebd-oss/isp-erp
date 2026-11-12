#!/usr/bin/env python3
"""Offline-queue D1/SQLite migration, audit and concurrency regression tests."""
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "migrations" / "2026-11-13_customer_connection_queue.sql"

def main():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.executescript("""
      PRAGMA foreign_keys=ON;
      CREATE TABLE customers(id INTEGER PRIMARY KEY, username TEXT, archived_at TEXT);
      CREATE TABLE packages(id INTEGER PRIMARY KEY, mikrotik_router_id INTEGER);
      CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY, branch_id INTEGER, pop_id INTEGER, is_active INTEGER);
      CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY, mikrotik_router_id INTEGER, is_active INTEGER);
      CREATE TABLE customer_network_devices(customer_id INTEGER, router_id INTEGER, status TEXT);
      CREATE TABLE invoices(id INTEGER PRIMARY KEY, customer_id INTEGER, amount REAL, status TEXT);
      CREATE TABLE payments(id INTEGER PRIMARY KEY, customer_id INTEGER, amount REAL);
      INSERT INTO customers VALUES(1,'pppoe-test',NULL);
      INSERT INTO invoices VALUES(1,1,1500,'unpaid');
      INSERT INTO payments VALUES(1,1,250);
    """)
    initial_financial = [tuple(r) for r in db.execute("SELECT * FROM invoices")] + [tuple(r) for r in db.execute("SELECT * FROM payments")]
    db.executescript(MIGRATION.read_text(encoding="utf-8"))
    # Applying the additive migration a second time must be safe.
    db.executescript(MIGRATION.read_text(encoding="utf-8"))
    db.execute("INSERT INTO customer_connection_control(customer_id,desired_state,version,requested_pppoe_username,requested_by_staff_id) VALUES (1,'off',1,'pppoe-test',7)")
    assert db.execute("SELECT action,version,actor_staff_id FROM customer_connection_control_audit").fetchone()[:] == ("requested",1,7)
    db.execute("UPDATE customer_connection_control SET desired_state='on',version=2,requested_pppoe_username='pppoe-test',requested_by_staff_id=8,sync_state='pending' WHERE customer_id=1 AND version=1")
    assert db.execute("SELECT COUNT(*) FROM customer_connection_control_audit WHERE action='requested'").fetchone()[0] == 2
    # A stale version cannot overwrite the latest operator instruction or add a fake audit.
    stale = db.execute("UPDATE customer_connection_control SET desired_state='off',version=2 WHERE customer_id=1 AND version=1")
    assert stale.rowcount == 0
    assert db.execute("SELECT COUNT(*) FROM customer_connection_control_audit").fetchone()[0] == 2
    # Router-reported failure remains retryable with an accurate router audit record.
    db.execute("""UPDATE customer_connection_control
         SET sync_state='failed',retry_count=retry_count+1,last_attempt_router_id=5,last_error='missing_secret'
         WHERE customer_id=1 AND version=2 AND sync_state='pending'""")
    failed = db.execute("SELECT action,router_id,detail FROM customer_connection_control_audit ORDER BY id DESC LIMIT 1").fetchone()
    assert tuple(failed) == ("failed",5,"missing_secret")
    # Successful verified ACK marks synced without any lifecycle or financial mutation.
    db.execute("""UPDATE customer_connection_control SET sync_state='synced',
         last_synced_state=desired_state,last_synced_at=datetime('now'),last_error=NULL,
         last_attempt_router_id=5,retry_count=0 WHERE customer_id=1 AND version=2 AND sync_state='failed'""")
    row = db.execute("SELECT desired_state,sync_state,last_synced_state FROM customer_connection_control WHERE customer_id=1").fetchone()
    assert tuple(row) == ("on","synced","on")
    assert db.execute("SELECT action,router_id FROM customer_connection_control_audit ORDER BY id DESC LIMIT 1").fetchone()[:] == ("synced",5)
    assert [tuple(r) for r in db.execute("SELECT * FROM invoices")] + [tuple(r) for r in db.execute("SELECT * FROM payments")] == initial_financial
    assert db.execute("SELECT username,archived_at FROM customers WHERE id=1").fetchone()[:] == ("pppoe-test",None)
    print("PASS: additive queue migration, atomic audit, stale request, retry, ack, billing preservation")

if __name__ == "__main__":
    main()
