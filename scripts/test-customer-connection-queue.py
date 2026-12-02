#!/usr/bin/env python3
"""Offline-queue D1/SQLite migration, audit and concurrency regression tests."""
import sqlite3
import re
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
    extended_router_pull_tests()
    verify_single_onoff_control()


def extended_router_pull_tests():
    """Run the *exact* SELECT SQL extracted from the TypeScript queue implementation."""
    source = (ROOT / "app" / "lib" / "customer-connection.server.ts").read_text(encoding="utf-8")
    found = re.search(r"const query=\x60(.*?)\x60;", source, re.S)
    assert found, "Router pull query not found in actual TypeScript source"
    grace = (ROOT / "app/lib/customer-grace.ts").read_text(encoding="utf-8")
    grace_sql = re.search(r"export const customerGraceSql = `([^`]+)`", grace, re.S).group(1)
    pull = found.group(1).replace("${customerGraceSql}", grace_sql).replace('${cascade?"AND q.requested_by_staff_id IS NULL":""}', "")

    updated = re.search(
        r'const write=db\.prepare\(\s*"(UPDATE customer_connection_control SET .*?)"\s*\)\.bind',
        source, re.S
    )
    assert updated, "ACK compare-and-swap query not found in actual TypeScript source"
    ack_sql = updated.group(1)
    assert ack_sql.count("?") == 11, "ACK SQL parameter count changed"

    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE customers(
           id INTEGER PRIMARY KEY, username TEXT, package_id INTEGER,
           archived_at TEXT, status TEXT DEFAULT 'active',is_vip INTEGER DEFAULT 0);
        CREATE TABLE packages(id INTEGER PRIMARY KEY, mikrotik_router_id INTEGER);
        CREATE TABLE erp_mikrotik_routers(
           id INTEGER PRIMARY KEY, branch_id INTEGER, pop_id INTEGER, is_active INTEGER);
        CREATE TABLE network_ingest_routers(
           id INTEGER PRIMARY KEY, mikrotik_router_id INTEGER, is_active INTEGER);
        CREATE TABLE customer_network_devices(customer_id INTEGER, router_id INTEGER, status TEXT);
        CREATE TABLE invoices(id INTEGER PRIMARY KEY, customer_id INTEGER, amount REAL);
        CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
        CREATE TABLE payments(id INTEGER PRIMARY KEY, customer_id INTEGER, amount REAL);
        INSERT INTO erp_mikrotik_routers VALUES(7,1,1,1);
        INSERT INTO erp_mikrotik_routers VALUES(8,2,1,1);
        INSERT INTO network_ingest_routers VALUES(20,7,1);
        INSERT INTO network_ingest_routers VALUES(21,8,1);
        INSERT INTO packages VALUES(10,7);
        INSERT INTO packages VALUES(11,8);
        INSERT INTO customers VALUES(1,'test_ppp',10,NULL,'active',0);
        INSERT INTO invoices VALUES(1,1,1000);
        INSERT INTO payments VALUES(1,1,200);
        ALTER TABLE customers ADD COLUMN mikrotik_router_id INTEGER;
        ALTER TABLE customers ADD COLUMN expire_date TEXT;
        ALTER TABLE invoices ADD COLUMN archived_at TEXT;
        ALTER TABLE invoices ADD COLUMN status TEXT;
        ALTER TABLE invoices ADD COLUMN due_date TEXT;
        ALTER TABLE payments ADD COLUMN invoice_id INTEGER;
        ALTER TABLE payments ADD COLUMN payment_status TEXT;
        ALTER TABLE payments ADD COLUMN discount_amount REAL;
    """)
    financial = (
        [tuple(x) for x in db.execute("SELECT * FROM invoices")] +
        [tuple(x) for x in db.execute("SELECT * FROM payments")]
    )
    db.executescript(MIGRATION.read_text(encoding="utf-8"))
    # Disconnected router never fetches. ERP state remains pending (rather than falsely synced).
    db.execute("""INSERT INTO customer_connection_control(
        customer_id,desired_state,version,requested_pppoe_username,requested_by_staff_id
        ) VALUES(1,'off',1,'test_ppp',5)""")
    assert db.execute("SELECT sync_state FROM customer_connection_control WHERE customer_id=1").fetchone()[0] == "pending"

    def commands(router_id):
        return [dict(row) for row in db.execute(pull, (router_id,)).fetchall()]

    assert [x["version"] for x in commands(20)] == [1]
    assert commands(21) == [], "Command leaked to a different router"
    db.execute("UPDATE customers SET mikrotik_router_id=8 WHERE id=1")
    assert commands(20)==[] and len(commands(21))==1
    db.execute("UPDATE customers SET mikrotik_router_id=NULL WHERE id=1")

    # VIP/grace protect automatic queued OFF, without overriding explicit staff OFF.
    db.execute("UPDATE customers SET is_vip=1 WHERE id=1")
    assert len(commands(20)) == 1, "VIP must preserve an explicit manual OFF"
    db.execute("UPDATE customer_connection_control SET requested_by_staff_id=NULL WHERE customer_id=1")
    assert commands(20) == [], "VIP must block a queued automatic OFF at delivery"
    db.execute("UPDATE customer_connection_control SET desired_state='on' WHERE customer_id=1")
    assert len(commands(20)) == 1, "VIP must not block ON"
    db.execute("UPDATE customer_connection_control SET desired_state='off' WHERE customer_id=1")
    db.execute("UPDATE customers SET is_vip=0 WHERE id=1")
    assert len(commands(20)) == 1, "Unprotected automatic OFF remains deliverable"
    db.execute("INSERT INTO settings VALUES('billing.customer_grace_until.1','2999-12-31')")
    assert commands(20) == [], "Inclusive customer grace blocks automatic OFF"
    db.execute("UPDATE customer_connection_control SET requested_by_staff_id=5 WHERE customer_id=1")
    assert len(commands(20)) == 1, "Grace must preserve an explicit manual OFF"
    db.execute("DELETE FROM settings WHERE key='billing.customer_grace_until.1'")

    # Offline operator updates: only newest version must be exposed on reconnect.
    assert db.execute("""UPDATE customer_connection_control SET desired_state='on',version=2
         WHERE customer_id=1 AND version=1""").rowcount == 1
    assert db.execute("""UPDATE customer_connection_control SET desired_state='off',version=3
         WHERE customer_id=1 AND version=2""").rowcount == 1
    assert [x["version"] for x in commands(20)] == [3]
    # Simulate stale ACK's exact TypeScript version predicate: it MUST NOT change current data.
    stale = db.execute(ack_sql, ("synced",20,None,1,1,1,1,1,1,"off",20))
    assert stale.rowcount == 0
    assert db.execute("SELECT sync_state FROM customer_connection_control WHERE customer_id=1").fetchone()[0] == "pending"

    # ACK failure, then delayed retry; router reconnect and success.
    failed = db.execute(ack_sql, ("failed",20,"router_action_failed",0,0,0,0,1,3,"off",20))
    assert failed.rowcount == 1
    db.execute("UPDATE customer_connection_control SET next_retry_at=datetime('now','+60 seconds') WHERE customer_id=1")
    assert commands(20) == [], "Failed commands retried too early"
    db.execute("UPDATE customer_connection_control SET next_retry_at=datetime('now','-1 second') WHERE customer_id=1")
    assert len(commands(20)) == 1
    synced = db.execute(ack_sql, ("synced",20,None,1,1,1,1,1,3,"off",20))
    assert synced.rowcount == 1
    assert commands(20) == []
    actual = db.execute("SELECT desired_state,last_synced_state,sync_state,retry_count FROM customer_connection_control WHERE customer_id=1").fetchone()
    assert tuple(actual) == ("off","off","synced",0)

    # Duplicate PPPoE IDs must fail closed, even with an otherwise valid router map.
    db.execute("UPDATE customer_connection_control SET desired_state='on',version=4,sync_state='pending' WHERE customer_id=1")
    db.execute("INSERT INTO customers(id,username,package_id,archived_at,status,is_vip) VALUES(2,'TEST_PPP',11,NULL,'active',0)")
    assert commands(20) == [], "Duplicate PPPoE identity should block pull"
    db.execute("UPDATE customers SET username='different_user' WHERE id=2")
    assert len(commands(20)) == 1

    # Explicit conflicting customer device router mapping must fail closed.
    db.execute("INSERT INTO customer_network_devices VALUES(1,8,'online')")
    assert commands(20) == [], "Conflicting router mapping should block pull"
    db.execute("DELETE FROM customer_network_devices WHERE customer_id=1")

    # Changed PPPoE name must block stale instruction, rather than acting on a new subscriber.
    db.execute("UPDATE customers SET username='renamed_ppp' WHERE id=1")
    assert commands(20) == []
    db.execute("UPDATE customers SET username='test_ppp' WHERE id=1")

    # Deactivated router, archived customer, and missing mapping each block pull.
    db.execute("UPDATE network_ingest_routers SET is_active=0 WHERE id=20")
    assert commands(20) == []
    db.execute("UPDATE network_ingest_routers SET is_active=1 WHERE id=20")
    db.execute("UPDATE customers SET archived_at=datetime('now') WHERE id=1")
    assert commands(20) == []
    db.execute("UPDATE customers SET archived_at=NULL,package_id=NULL WHERE id=1")
    assert commands(20) == []
    assert db.execute("SELECT status FROM customers WHERE id=1").fetchone()[0] == "active"
    assert [tuple(x) for x in db.execute("SELECT * FROM invoices")] + [tuple(x) for x in db.execute("SELECT * FROM payments")] == financial
    print("PASS: actual Router Pull SQL, offline/reconnect versions, stale ACK, retries, router scope, PPPoE uniqueness, billing")

def verify_single_onoff_control():
    """Guard against duplicate Internet controls in Client and Billing views."""
    component = (ROOT / "app" / "components" / "customer-connection-control.tsx").read_text(encoding="utf-8")
    assert 'role="switch"' in component
    assert component.count('role="switch"') == 1, "Exactly one Internet switch required"
    # The approved V4 switch displays two ON/OFF segments rather than the old
    # text-only PPPoE button. Confirm both configured states and the accessible
    # Unknown state while preserving the single actual switch and audit flow.
    assert 'displayed==="on"?(confirmed?"#15803d":"#64748b"):"transparent"' in component, "Only confirmed ON is green; pending/disconnected ON is gray"
    assert 'displayed==="off"?(confirmed?"#dc2626":"#64748b"):"transparent"' in component, "Only confirmed OFF is red; pending/disconnected OFF is gray"
    assert 'const confirmed=connectionState==="on"||connectionState==="off";' in component
    assert 'agent&&agent.agent_online!==1?"disconnected"' in component and 'data-connection-state={connectionState}' in component
    assert 'aria-label={`${customerIdentity} · ${t("PPPoE desired state")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"}' in component, "Announce customer identity and requested ON/OFF/Unknown state on the switch"
    single_control = component.split('export function CustomerConnectionBulkControl')[0]
    assert 'window.confirm' not in single_control, "Per-client ON/OFF sends its guarded request directly"
    assert 't("Actual connection")' in component and 'observed==="off"?"Offline":"Unknown"' in component, "Show live connectivity separately, including Unknown"
    assert 'background:"var(--jos-paper, #fff)"' in component, "Use the ERP theme background rather than implying a live connection state with button color"
    assert 't(actualStatus)' in component and '#166534' in component and '#b4232c' in component and '#64748b' in component, "Live Online/Offline/Unknown use green/red/neutral"
    assert "Pending Sync" in component and "Sync failed" in component and "Synced" in component
    assert 'observedStatus' in component, "Preserve original switch and live status"
    assert 'const switchable=Boolean(allowed&&!busy&&loaded&&mapped&&unique&&Number.isSafeInteger(customerId)&&customerId>0);' in component, "Block actions without valid customer identity, verified router mapping and unique PPPoE login"
    assert 'onClick={()=>void requestState(displayed==="on"?"off":"on")}' in component, "Unknown switch should request Internet ON"
    assert "if(!allowed)return;" in component and "if(lazy||!allowed)return;" not in component, "Hydrate saved ON/OFF even for lazy rows"
    assert "const displayed:State|null=optimistic??desired;" in component, "Do not infer configured PPPoE state from observed connectivity"
    assert 'aria-checked={displayed===null?"mixed":displayed==="on"}' in component, "Unknown configured state must be accessible and indeterminate"
    pages = {
        "customers._index.tsx": "observedStatus={canShowPresence?customer.connection_status:undefined}",
        "billing-list.tsx": "observedStatus={observedPresence(r)}",
        "customers.$customerId.tsx": "observedStatus={c.connection_status}",
        "customers.$customerId.edit.tsx": "observedStatus={c.connection_status}",
    }
    for filename, expected in pages.items():
        file = ROOT / "app" / "routes" / filename
        source = file.read_text(encoding="utf-8")
        assert source.count("<CustomerConnectionControl ") == 1, f"Duplicate controls in {filename}"
        assert expected in source, f"Missing live status binding in {filename}"
        # A relocated list summary must still obey its original field visibility.
        if filename in ("customers._index.tsx", "billing-list.tsx"):
            assert 'statusVisible={canShowPresence}' in source, f"List summary bypasses status field visibility in {filename}"
        if filename == "customers._index.tsx":
            assert 'connectionHistory={canShowPresence?customer.connection_history:undefined}' in source, "Hidden Client status must not receive connection history"
            assert 'statusSourceColumns={["c19","c20"]}' in source, "Relocated Client summary must preserve both source column guards"
        assert 'aria-label={`MikroTik connection' not in source, f"Legacy duplicate slider found in {filename}"
    print("PASS: single V4 segmented ON/OFF switch, accessible requested state, separate observed state, queue indication, four pages")

if __name__ == "__main__":
    main()
