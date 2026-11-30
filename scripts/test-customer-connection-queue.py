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
    grace_sql = re.search(r'export const customerGraceSql = "([^"]+)"', grace).group(1)
    pull = found.group(1).replace("${customerGraceSql}", grace_sql).replace('${cascade?"AND q.requested_by_staff_id IS NULL":""}', "").replace("${fence}", "")

    updated = re.search(
        r'const write=db\.prepare\(\s*"(UPDATE customer_connection_control SET .*?)"\+fence\s*\)\.bind',
        source, re.S
    )
    assert updated, "ACK compare-and-swap query not found in actual TypeScript source"
    ack_sql = updated.group(1)
    assert ack_sql.count("?") == 10, "ACK SQL parameter count changed"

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
    stale = db.execute(ack_sql, ("synced",20,None,1,1,1,1,1,1,"off"))
    assert stale.rowcount == 0
    assert db.execute("SELECT sync_state FROM customer_connection_control WHERE customer_id=1").fetchone()[0] == "pending"

    # ACK failure, then delayed retry; router reconnect and success.
    failed = db.execute(ack_sql, ("failed",20,"router_action_failed",0,0,0,0,1,3,"off"))
    assert failed.rowcount == 1
    db.execute("UPDATE customer_connection_control SET next_retry_at=datetime('now','+60 seconds') WHERE customer_id=1")
    assert commands(20) == [], "Failed commands retried too early"
    db.execute("UPDATE customer_connection_control SET next_retry_at=datetime('now','-1 second') WHERE customer_id=1")
    assert len(commands(20)) == 1
    synced = db.execute(ack_sql, ("synced",20,None,1,1,1,1,1,3,"off"))
    assert synced.rowcount == 1
    assert commands(20) == []
    actual = db.execute("SELECT desired_state,last_synced_state,sync_state,retry_count FROM customer_connection_control WHERE customer_id=1").fetchone()
    assert tuple(actual) == ("off","off","synced",0)

    # Duplicate PPPoE IDs must fail closed, even with an otherwise valid router map.
    db.execute("UPDATE customer_connection_control SET desired_state='on',version=4,sync_state='pending' WHERE customer_id=1")
    db.execute("INSERT INTO customers VALUES(2,'TEST_PPP',11,NULL,'active',0)")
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
        "customers._index.tsx": 'observedStatus={phoneRoster&&!sourceFieldVisible("c20")?null:customer.connection_status}',
        "billing-list.tsx": "observedStatus={observedPresence(r)}",
        "customers.$customerId.tsx": "observedStatus={c.connection_status}",
        "customers.$customerId.edit.tsx": "observedStatus={c.connection_status}",
    }
    for filename, expected in pages.items():
        file = ROOT / "app" / "routes" / filename
        source = file.read_text(encoding="utf-8")
        assert source.count("<CustomerConnectionControl ") == 1, f"Duplicate controls in {filename}"
        assert expected in source, f"Missing live status binding in {filename}"
        assert 'aria-label={`MikroTik connection' not in source, f"Legacy duplicate slider found in {filename}"
    print("PASS: single V4 segmented ON/OFF switch, accessible requested state, separate observed state, queue indication, four pages")


def verify_oracle_attempt_reservation():
    # Exercise the exact draft SQL and additive migration, not a second queue.
    source = (ROOT / "app/lib/nms-snmp-secret.server.ts").read_text(encoding="utf8")
    sql = re.search(r"const reserveOracleAttemptSQL=\x60(.*?)\x60;", source, re.S).group(1)
    snapshot = re.search(r'const routerSnapshotSQL="([^"]+)"', source).group(1)
    actor_guard = re.search(r"const oracleCurrentActorSQL=\x60(.*?)\x60;", source, re.S).group(1)
    maintenance_guard = re.search(r"const oracleMaintenanceClearSQL=`(.*?)`;", source, re.S).group(1)
    sql = sql.replace("${routerSnapshotSQL}", snapshot).replace("${oracleCurrentActorSQL}", actor_guard).replace("${oracleMaintenanceClearSQL}", maintenance_guard)
    migration = (ROOT / "migrations/2026-11-27-oracle-command-attempt-journal.sql").read_text(encoding="utf8")
    db = sqlite3.connect(":memory:")
    db.executescript("""
      PRAGMA foreign_keys=ON;
      CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,archived_at TEXT,protocol_type TEXT,mikrotik_router_id INTEGER,package_id INTEGER);
      CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
      CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
      CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
      CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
      CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
      CREATE TABLE router_maintenance_policies(router_id INTEGER PRIMARY KEY,tenant_id TEXT,paused INTEGER);
      INSERT INTO reseller_wallet_installation VALUES(1,'fixture-tenant');
      CREATE TABLE mikrotik_dispatch_locks(customer_id INTEGER PRIMARY KEY,token TEXT,expires_at TEXT);
      CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
      CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
      CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
      CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
      CREATE TABLE roles(id INTEGER PRIMARY KEY);
      CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
      CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
      CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
      INSERT INTO staff VALUES(11,'staff',1);
      INSERT INTO staff_branch_scopes VALUES(11,4,5);
      INSERT INTO permissions VALUES(1,'customers.update'),(2,'network.mikrotik.manage'),(3,'*');
      INSERT INTO roles VALUES(1);
      INSERT INTO staff_role_assignments VALUES(11,1);
      INSERT INTO role_permissions VALUES(1,1,1),(1,2,1);
      CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY AUTOINCREMENT,router_id INTEGER,customer_id INTEGER,operation TEXT,force_password INTEGER,status TEXT,claimed_at TEXT,attempt_count INTEGER,completed_at TEXT,last_error TEXT);
      CREATE UNIQUE INDEX one_open ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
      INSERT INTO customers VALUES(1,'fixture-user',NULL,'pppoe',3,NULL),(2,'legacy',NULL,'pppoe',3,NULL);
      INSERT INTO erp_mikrotik_routers VALUES(3,1,4,5),(8,1,4,5);
      INSERT INTO network_ingest_routers VALUES(7,3,1),(9,8,1);
      INSERT INTO settings VALUES('registration','reg'),('test','test'),('management','management'),('approval','approval');
      INSERT INTO mikrotik_dispatch_locks VALUES(1,'lock',datetime('now','+10 minutes'));
      INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,force_password,status,claimed_at,attempt_count) VALUES(3,2,'sync',0,'claimed',datetime('now','-5 minutes'),1);
    """)
    db.executescript(MIGRATION.read_text(encoding="utf-8"))
    db.execute("INSERT INTO customer_connection_control(customer_id,version,requested_by_staff_id,desired_state,sync_state,retry_count,next_retry_at,requested_pppoe_username) VALUES(1,6,11,'off','pending',0,NULL,'fixture-user')")
    legacy = db.execute("SELECT * FROM mikrotik_agent_commands WHERE customer_id=2").fetchone()
    db.executescript(migration)
    db.executescript(migration)
    args = ["a"*64,3,7,"b"*64,"c"*64,"d"*64,"f"*64,1,6,11,"off",3,3,"lock","registration","reg","test","test","management","management","approval","approval",3,7,4,5]
    assert sql.count("?")==len(args)
    def reserve(**overrides):
        values=args.copy()
        for key,value in overrides.items(): values[int(key[1:])]=value
        return db.execute(sql,values).rowcount
    def missing_maintenance_schema_denied(*statements):
        # Only the in-memory fixture is changed. The Oracle write admission
        # must fail closed on incomplete main/draft schema integration.
        for table in ("router_maintenance_policies", "reseller_wallet_installation"):
            db.execute("SAVEPOINT missing_maintenance_schema")
            try:
                db.execute("ALTER TABLE " + table + " RENAME TO missing_maintenance_fixture")
                for statement, bindings in statements:
                    try:
                        db.execute(statement, bindings)
                    except sqlite3.OperationalError as error:
                        assert "no such table: " + table in str(error), error
                    else:
                        raise AssertionError("Oracle admission accepted missing " + table)
            finally:
                db.execute("ROLLBACK TO missing_maintenance_schema")
                db.execute("RELEASE missing_maintenance_schema")
    missing_maintenance_schema_denied((sql, args))
    assert db.execute("SELECT count(*) FROM mikrotik_oracle_command_attempts").fetchone() == (0,)
    # Deny changed authority, wrong scope, old version, lock, ambiguous mapping,
    # stale or already attempted intent, and any preexisting legacy open row.
    for change,restore in [
      ("UPDATE settings SET value='revoked' WHERE key='approval'", "UPDATE settings SET value='approval' WHERE key='approval'"),
      ("UPDATE settings SET value='rotated' WHERE key='registration'", "UPDATE settings SET value='reg' WHERE key='registration'"),
      ("UPDATE settings SET value='restaged' WHERE key='management'", "UPDATE settings SET value='management' WHERE key='management'"),
      ("UPDATE erp_mikrotik_routers SET pop_id=6 WHERE id=3", "UPDATE erp_mikrotik_routers SET pop_id=5 WHERE id=3"),
      ("UPDATE network_ingest_routers SET is_active=0 WHERE id=7", "UPDATE network_ingest_routers SET is_active=1 WHERE id=7"),
      ("UPDATE customer_connection_control SET version=7 WHERE customer_id=1", "UPDATE customer_connection_control SET version=6 WHERE customer_id=1"),
      ("UPDATE customer_connection_control SET retry_count=1 WHERE customer_id=1", "UPDATE customer_connection_control SET retry_count=0 WHERE customer_id=1"),
      ("UPDATE mikrotik_dispatch_locks SET expires_at=datetime('now','-1 second')", "UPDATE mikrotik_dispatch_locks SET expires_at=datetime('now','+10 minutes')"),
      ("INSERT INTO customer_network_devices VALUES(1,8,'active')", "DELETE FROM customer_network_devices"),
      ("UPDATE customers SET username='fixture-user' WHERE id=2", "UPDATE customers SET username='legacy' WHERE id=2"),
      ("INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,force_password,status,attempt_count) VALUES(8,1,'sync',0,'pending',0)", "DELETE FROM mikrotik_agent_commands WHERE customer_id=1"),
    ]:
        db.execute(change)
        assert reserve()==0, change
        assert db.execute("SELECT count(*) FROM mikrotik_oracle_command_attempts").fetchone()[0]==0
        db.execute(restore)
    for tenant, paused, expected in (("fixture-tenant",1,0),("foreign-tenant",0,0),("fixture-tenant",0,1)):
        db.execute("SAVEPOINT maintenance_reserve")
        db.execute("INSERT INTO router_maintenance_policies VALUES(3,?,?)",(tenant,paused))
        assert reserve()==expected, (tenant,paused)
        db.execute("ROLLBACK TO maintenance_reserve")
        db.execute("RELEASE maintenance_reserve")
    assert reserve(p9=12)==0 and reserve(p13="wrong")==0
    # Revocation, account suspension and permission/scope changes are checked
    # atomically, including the current actor's individual overrides.
    for changes,expected in (
        ("UPDATE staff SET is_active=0",0),
        ("DELETE FROM staff",0),
        ("INSERT INTO hrm_staff_account_controls VALUES(11,0,0)",0),
        ("INSERT INTO hrm_staff_account_controls VALUES(11,1,9999999999999)",0),
        ("DELETE FROM staff_branch_scopes",0),
        ("UPDATE staff_branch_scopes SET branch_id=9",0),
        ("UPDATE staff_branch_scopes SET pop_id=9",0),
        ("UPDATE staff_branch_scopes SET pop_id=NULL",1),
        ("DELETE FROM role_permissions WHERE permission_id=1",0),
        ("DELETE FROM role_permissions WHERE permission_id=2",0),
        ("DELETE FROM staff_role_assignments",0),
        ("INSERT INTO hrm_staff_permission_overrides VALUES(11,1,0)",0),
        ("INSERT INTO hrm_staff_permission_overrides VALUES(11,2,0)",0),
        ("UPDATE role_permissions SET allowed=0 WHERE permission_id=2; INSERT INTO hrm_staff_permission_overrides VALUES(11,2,1)",1),
        ("DELETE FROM role_permissions; INSERT INTO role_permissions VALUES(1,3,1)",1),
        ("DELETE FROM role_permissions; INSERT INTO role_permissions VALUES(1,3,1); INSERT INTO hrm_staff_permission_overrides VALUES(11,3,0)",0),
        ("UPDATE staff SET role='admin'; DELETE FROM staff_branch_scopes; DELETE FROM role_permissions",1),
        ("UPDATE staff SET role='admin'; INSERT INTO hrm_staff_account_controls VALUES(11,0,0)",0),
        ("UPDATE customer_connection_control SET requested_at='invalid'",0),
    ):
        db.execute("SAVEPOINT current_actor")
        for statement in changes.split(";"):
            db.execute(statement)
        assert reserve()==expected, changes
        assert db.execute("SELECT count(*) FROM mikrotik_oracle_command_attempts").fetchone()[0]==expected
        db.execute("ROLLBACK TO current_actor")
        db.execute("RELEASE current_actor")
    assert reserve()==1
    owned = db.execute("SELECT command_id,customer_id,router_id,control_version,actor_staff_id,desired_state,outcome FROM mikrotik_oracle_command_attempts").fetchone()
    assert owned[1:]==(1,3,6,11,"off",None)
    assert db.execute("SELECT customer_id,router_id,status,attempt_count,force_password FROM mikrotik_agent_commands WHERE id=?", (owned[0],)).fetchone()==(1,3,"claimed",1,0)
    assert reserve(p0="e"*64)==0
    # The direct telemetry pull/ACK fence is also checked in SQL, not just UI.
    control_source = (ROOT / "app/lib/customer-connection.server.ts").read_text(encoding="utf8")
    control_fence = re.search(r"const ORACLE_CONTROL_FENCE = \x60(.*?)\x60;", control_source, re.S).group(1)
    query = "SELECT customer_id FROM customer_connection_control WHERE customer_id=?" + control_fence
    assert db.execute(query,(1,)).fetchone() is None
    assert db.execute("UPDATE customer_connection_control SET sync_state='synced' WHERE customer_id=?" + control_fence,(1,)).rowcount == 0
    db.execute("UPDATE customer_connection_control SET version=7 WHERE customer_id=1")
    assert db.execute(query,(1,)).fetchone() is None
    db.execute("UPDATE customer_connection_control SET version=6 WHERE customer_id=1")
    db.execute("INSERT INTO customer_connection_control(customer_id,version,requested_by_staff_id,desired_state,sync_state,retry_count,next_retry_at,requested_pppoe_username) VALUES(2,1,11,'on','pending',0,NULL,'legacy')")
    assert db.execute(query,(2,)).fetchone()==(2,)
    assert db.execute("UPDATE customer_connection_control SET sync_state='synced' WHERE customer_id=?" + control_fence,(2,)).rowcount == 1
    # Historical exact versions stay fenced even after a terminal receipt;
    # only an explicit newer version can follow a confirmed pre-write rejection.
    db.execute("SAVEPOINT control_terminal")
    receipt_sql = "INSERT INTO mikrotik_oracle_command_receipts(attempt,command_id,customer_id,router_id,telemetry_router_id,control_version,generation,revision,test_revision,outcome) VALUES(?,?,?,?,?,?,?,?,?,?)"
    receipt_args = ["a"*64,owned[0],1,3,7,6,"b"*64,"c"*64,"d"*64,"rejected_before_write"]
    db.execute(receipt_sql,receipt_args)
    assert db.execute("SELECT status,last_error FROM mikrotik_agent_commands WHERE id=?", (owned[0],)).fetchone()==("failed","rejected_before_write")
    assert reserve(p0="e"*64)==0, "terminal exact control version must never reserve again"
    assert db.execute(query,(1,)).fetchone() is None
    db.execute("UPDATE customer_connection_control SET version=7 WHERE customer_id=1")
    assert db.execute(query,(1,)).fetchone()==(1,)
    db.execute("ROLLBACK TO control_terminal")
    db.execute("RELEASE control_terminal")
    assert "if(await oracleOwnsCurrentControl(db,customerId))" in control_source
    assert '" +fence' not in control_source
    cascade_source = (ROOT / "app/lib/mikrotik-cascade.server.ts").read_text(encoding="utf8")
    assert "if(await oracleOwnsCurrentControl(env.DB,subject.customerId))" in cascade_source
    assert "if(await oracleOwnsCurrentControl(db,customerId))" in cascade_source
    assert "if(await unresolvedOracleAttempt(db,customerId))" in cascade_source
    # Exercise the exact legacy ownership predicate in poll, claim, and ACK.
    agent = (ROOT / "workers/lib/mikrotik-agent.ts").read_text(encoding="utf8")
    fence = re.search(r"const ORACLE_LEGACY_QUEUE_FENCE = \x60(.*?)\x60;", agent, re.S).group(1)
    assert "FROM sqlite_master WHERE type='table' AND name='mikrotik_oracle_command_attempts'" in agent
    assert 'return journal ? ORACLE_LEGACY_QUEUE_FENCE : "";' in agent
    assert agent.count("${legacyFence}") >= 3 and "status='claimed'\"+legacyFence" in agent
    assert "force_password=1 WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed')\"+fence" in agent
    legacy_poll = "SELECT id FROM mikrotik_agent_commands WHERE router_id=? AND (status='pending' OR (status='claimed' AND claimed_at<=datetime('now','-2 minutes')))" + fence + " ORDER BY id"
    db.execute("UPDATE mikrotik_agent_commands SET claimed_at=datetime('now','-10 minutes') WHERE id=?", (legacy[0],))
    assert db.execute(legacy_poll,(3,)).fetchall()==[(legacy[0],)]
    legacy_ack = "SELECT id FROM mikrotik_agent_commands WHERE id=? AND router_id=? AND status='claimed'" + fence
    assert db.execute(legacy_ack,(owned[0],3)).fetchone() is None
    assert db.execute(legacy_ack,(legacy[0],3)).fetchone()==(legacy[0],)
    legacy_claim = "UPDATE mikrotik_agent_commands SET attempt_count=attempt_count+1 WHERE id=? AND router_id=? AND status='claimed'" + fence
    assert db.execute(legacy_claim,(owned[0],3)).rowcount==0
    assert db.execute(legacy_claim,(legacy[0],3)).rowcount==1
    db.execute("UPDATE mikrotik_agent_commands SET attempt_count=1,claimed_at=? WHERE id=?", (legacy[6],legacy[0]))

    def blocked(query, params=()):
        try:
            db.execute(query,params)
        except sqlite3.IntegrityError:
            return
        raise AssertionError("Expected immutable journal rejection: "+query)
    blocked("UPDATE mikrotik_oracle_command_attempts SET control_version=7")
    blocked("UPDATE mikrotik_oracle_command_attempts SET grant_snapshot_hash=?",("e"*64,))
    blocked("UPDATE mikrotik_oracle_command_attempts SET command_id=1")
    blocked("DELETE FROM mikrotik_oracle_command_attempts")
    blocked("DELETE FROM mikrotik_agent_commands WHERE id=?", (owned[0],))
    for change in ("status='pending'", "status='completed'", "status='failed'",
                   "claimed_at=datetime('now')", "attempt_count=attempt_count+1",
                   "force_password=1", "customer_id=2", "router_id=8"):
        blocked("UPDATE mikrotik_agent_commands SET "+change+" WHERE id=?", (owned[0],))
    blocked("INSERT OR REPLACE INTO mikrotik_agent_commands(id,router_id,customer_id,operation,status) VALUES(?,8,2,'sync','pending')", (owned[0],))
    for router in (3,8):
        assert db.execute("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(?,1,'sync','pending')", (router,)).rowcount==0
    blocked("UPDATE mikrotik_oracle_command_attempts SET outcome='verified',outcome_at=datetime('now')")
    for index in range(9):
        wrong=receipt_args.copy()
        wrong[index]=99 if isinstance(wrong[index],int) else "f"*64
        blocked(receipt_sql,wrong)
    assert db.execute("SELECT COUNT(*) FROM mikrotik_oracle_command_receipts").fetchone()[0]==0
    assert db.execute("SELECT status FROM mikrotik_agent_commands WHERE id=?", (owned[0],)).fetchone()==("claimed",)
    import json, hashlib
    binding=json.dumps({"endpoint":"https://fixture.invalid/api/nms/agent-config","router_id":3,"telemetry_router_id":7,"command_id":owned[0],"customer_id":1,"control_version":6,"attempt":"a"*64,"revision":"c"*64,"desired_state":"off","username_hash":hashlib.sha256(("oracle-pppoe-state-v1\n"+"a"*64+"\nfixture-user").encode()).hexdigest(),"path":{"ip":"10.0.0.5","port":2208,"transport":"api-ssl","access_mode":"private","tls_server_name":"fixture.invalid","serial":"FIXTURE1"}},separators=(",",":"))
    proof_sql = "INSERT INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json) VALUES(?,?,?)"
    proof_args = ("a"*64,"e"*64,binding)
    def seed_consumed_permit():
        # Synthetic fixture ONLY: the actual authorization SQL is exercised
        # independently below. This isolates the receipt/projection trigger.
        db.execute(proof_sql,proof_args)
        db.execute("UPDATE mikrotik_oracle_command_delivery SET authorized_at=datetime('now') WHERE attempt=?",("a"*64,))
    blocked(receipt_sql,receipt_args[:-1]+["verified"])
    db.execute("SAVEPOINT unconsumed_proof")
    db.execute(proof_sql,proof_args)
    blocked(receipt_sql,receipt_args[:-1]+["verified"])
    db.execute("ROLLBACK TO unconsumed_proof")
    db.execute("RELEASE unconsumed_proof")
    for offset in ("-1 minute","+3 minutes","+6 minutes","invalid"):
        db.execute("SAVEPOINT bad_permit_time")
        db.execute(proof_sql,proof_args)
        db.execute("UPDATE mikrotik_oracle_command_delivery SET authorized_at=COALESCE(datetime('now',?),?) WHERE attempt=?",(offset,offset,"a"*64))
        blocked(receipt_sql,receipt_args[:-1]+["verified"])
        db.execute("ROLLBACK TO bad_permit_time")
        db.execute("RELEASE bad_permit_time")
    # Receipts must remain durable when the current control or scope changed,
    # but never overwrite a newer or remapped intent or create a false sync audit.
    for mutation in (
        "UPDATE customer_connection_control SET version=7 WHERE customer_id=1",
        "UPDATE customer_connection_control SET requested_by_staff_id=12 WHERE customer_id=1",
        "UPDATE customer_connection_control SET requested_pppoe_username='other' WHERE customer_id=1",
        "UPDATE customer_connection_control SET desired_state='on' WHERE customer_id=1",
        "UPDATE customers SET username='changed' WHERE id=1",
        "UPDATE customers SET archived_at='now' WHERE id=1",
        "UPDATE customers SET mikrotik_router_id=8 WHERE id=1",
        "UPDATE erp_mikrotik_routers SET branch_id=99 WHERE id=3",
        "UPDATE erp_mikrotik_routers SET pop_id=NULL WHERE id=3",
        "UPDATE network_ingest_routers SET is_active=0 WHERE id=7",
        "INSERT INTO network_ingest_routers VALUES(6,3,1)",
        "INSERT INTO customer_network_devices VALUES(1,8,'active')",
        "UPDATE customers SET username='fixture-user' WHERE id=2",
        "UPDATE customer_connection_control SET sync_state='synced' WHERE customer_id=1",
    ):
        for outcome in ("verified","rejected_before_write","write_outcome_unconfirmed"):
            db.execute("SAVEPOINT stale_projection")
            if outcome=="verified":
                seed_consumed_permit()
            db.execute(mutation)
            before=db.execute("SELECT * FROM customer_connection_control WHERE customer_id=1").fetchone()
            audits=db.execute("SELECT count(*) FROM customer_connection_control_audit").fetchone()[0]
            db.execute(receipt_sql,receipt_args[:-1]+[outcome])
            assert db.execute("SELECT outcome,projection_state FROM mikrotik_oracle_command_attempts").fetchone()==(outcome,"stale"), mutation
            assert db.execute("SELECT * FROM customer_connection_control WHERE customer_id=1").fetchone()==before
            assert db.execute("SELECT count(*) FROM customer_connection_control_audit").fetchone()[0]==audits
            db.execute("ROLLBACK TO stale_projection")
            db.execute("RELEASE stale_projection")
    guard = re.search(r"const oracleManagementReceiptGuard=\x60(.*?)\x60;",source,re.S).group(1)
    insert = re.search(r"const oracleManagementReceiptInsert=\x60(.*?)\x60;",source,re.S).group(1).replace("${oracleManagementReceiptGuard}",guard)
    read = re.search(r"const oracleManagementReceiptRead=\x60(.*?)\x60;",source,re.S).group(1).replace("${oracleManagementReceiptGuard}",guard)
    unconsumed = read + " AND d.authorized_at IS NULL AND r.outcome='rejected_before_write'"
    auth_args=["a"*64,3,"b"*64,"e"*64,binding,"registration","reg"]
    db.execute("SAVEPOINT consumed_rejection_resolution")
    seed_consumed_permit()
    assert db.execute(insert,["rejected_before_write",*auth_args,"rejected_before_write"]).rowcount==1
    assert db.execute(read,auth_args).fetchone()==("rejected_before_write",)
    assert db.execute(unconsumed,auth_args).fetchone() is None
    db.execute("ROLLBACK TO consumed_rejection_resolution")
    db.execute("RELEASE consumed_rejection_resolution")
    # An expired reservation can terminate only when no delivery was issued,
    # or both windows elapsed and its exact delivery was never consumed.
    expire = re.search(r"const oracleManagementExpireUnusedSQL=`(.*?)`;",source,re.S).group(1)
    expire_args = ["a"*64,3,"b"*64,"registration","reg"]
    assert db.execute(expire,expire_args).rowcount==0
    # Test-only time-boundary substitution; the independent minimal fixture
    # exercises the unmodified SQL with an actually elapsed reservation.
    elapsed = expire.replace("datetime('now','-5 minutes')","datetime('now','+5 minutes')")
    assert elapsed!=expire
    for index in range(len(expire_args)):
        wrong=expire_args.copy()
        wrong[index]=99 if isinstance(wrong[index],int) else "wrong"
        assert db.execute(elapsed,wrong).rowcount==0
    both_elapsed = elapsed.replace("datetime('now','-2 minutes')","datetime('now','+2 minutes')")
    assert both_elapsed!=elapsed
    db.execute("SAVEPOINT expired_issued")
    db.execute(proof_sql,proof_args)
    assert db.execute(expire,expire_args).rowcount==0
    assert db.execute(elapsed,expire_args).rowcount==0
    assert db.execute(both_elapsed,expire_args).rowcount==1
    assert db.execute(unconsumed,auth_args).fetchone()==("rejected_before_write",)
    assert db.execute(insert,["write_outcome_unconfirmed",*auth_args,"write_outcome_unconfirmed"]).rowcount==0
    assert db.execute(both_elapsed,expire_args).rowcount==0
    assert db.execute("SELECT outcome FROM mikrotik_oracle_command_attempts").fetchone()==("rejected_before_write",)
    assert db.execute("SELECT authorized_at FROM mikrotik_oracle_command_delivery").fetchone()==(None,)
    blocked("UPDATE mikrotik_oracle_command_delivery SET authorized_at=datetime('now')")
    assert reserve(p0="e"*64)==0
    db.execute("ROLLBACK TO expired_issued")
    db.execute("RELEASE expired_issued")
    db.execute("SAVEPOINT expired_consumed")
    db.execute(proof_sql,proof_args)
    db.execute("UPDATE mikrotik_oracle_command_delivery SET authorized_at=datetime('now')")
    assert db.execute(both_elapsed,expire_args).rowcount==0
    db.execute("ROLLBACK TO expired_consumed")
    db.execute("RELEASE expired_consumed")
    for offset in ("-1 minute","+6 minutes","invalid"):
        db.execute("SAVEPOINT malformed_issuance")
        db.execute("INSERT INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json,issued_at) VALUES(?,?,?,COALESCE(datetime('now',?),?))",(*proof_args,offset,offset))
        assert db.execute(both_elapsed,expire_args).rowcount==0, offset
        db.execute("ROLLBACK TO malformed_issuance")
        db.execute("RELEASE malformed_issuance")
    db.execute("SAVEPOINT expired_unissued")
    assert db.execute(elapsed,expire_args).rowcount==1
    assert db.execute(elapsed,expire_args).rowcount==0
    assert db.execute("SELECT outcome FROM mikrotik_oracle_command_attempts").fetchone()==("rejected_before_write",)
    assert db.execute("SELECT status,last_error FROM mikrotik_agent_commands WHERE id=?",(owned[0],)).fetchone()==("failed","rejected_before_write")
    assert reserve(p0="e"*64)==0
    db.execute("ROLLBACK TO expired_unissued")
    db.execute("RELEASE expired_unissued")
    # Exercise the actual authenticated ACK route's SQL with a synthetic
    # immutable delivery proof. This does not issue any real host credential.
    db.execute("SAVEPOINT delivery_receipt")
    assert db.execute(unconsumed,auth_args).fetchone() is None
    assert db.execute(insert,["verified",*auth_args,"verified"]).rowcount==0
    blocked("INSERT INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json) VALUES(?,?,?)",("a"*64,"e"*64,binding.replace('"router_id":3','"router_id":8')))
    for bad in (binding.replace('"desired_state":"off"','"desired_state":"on"'),
                binding.replace('"username_hash":','"unbound_username_hash":')):
        blocked("INSERT INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json) VALUES(?,?,?)",("a"*64,"e"*64,bad))
    current_intent = re.search(r"const oracleManagementCurrentIntentSQL=`(.*?)`;", source, re.S).group(1).replace("${oracleCurrentActorSQL}",actor_guard).replace("${oracleMaintenanceClearSQL}",maintenance_guard)
    current_guard = re.search(r"const oracleManagementAuthorizationGuard=`(.*?)`;", source, re.S).group(1).replace("${oracleManagementCurrentIntentSQL}",current_intent)
    issue = re.search(r"const oracleManagementIssueSQL=`(.*?)`;", source, re.S).group(1).replace("${oracleManagementCurrentIntentSQL}",current_intent)
    authorize = re.search(r"const oracleManagementAuthorizeSQL=`(.*?)`;", source, re.S).group(1).replace("${oracleManagementAuthorizationGuard}",current_guard)
    check = re.search(r"const oracleManagementCheckSQL=`(.*?)`;", source, re.S).group(1).replace("${oracleManagementAuthorizationGuard}",current_guard)
    authorize_args=["a"*64,"e"*64,binding,"b"*64,"c"*64,"d"*64,"f"*64,"registration","reg","test","test","management","management","approval","approval"]
    assert authorize.count("?")==check.count("?")==len(authorize_args)
    issue_args=["e"*64,binding,"a"*64,3,7,"fixture-user","off",*authorize_args[3:]]
    assert issue.count("?")==len(issue_args)
    missing_maintenance_schema_denied((issue, issue_args), (check, authorize_args), (authorize, authorize_args))
    # The issuer cannot adopt an active dispatch, old grant/actor or changed intent.
    assert db.execute(issue,issue_args).rowcount==0
    db.execute("SAVEPOINT exact_issue")
    db.execute("DELETE FROM mikrotik_dispatch_locks WHERE customer_id=1")
    for index in range(2,len(issue_args)):
        wrong=issue_args.copy()
        wrong[index]="wrong"
        assert db.execute(issue,wrong).rowcount==0, index
    for change in (
        "UPDATE settings SET value='revoked' WHERE key='approval'",
        "UPDATE staff SET is_active=0 WHERE id=11",
        "DELETE FROM staff_branch_scopes",
        "DELETE FROM role_permissions WHERE permission_id=2",
        "UPDATE customer_connection_control SET version=7 WHERE customer_id=1",
        "UPDATE customer_connection_control SET desired_state='on' WHERE customer_id=1",
        "UPDATE customers SET username='other' WHERE id=1",
        "UPDATE customers SET mikrotik_router_id=8 WHERE id=1",
        "UPDATE erp_mikrotik_routers SET pop_id=99 WHERE id=3",
        "UPDATE network_ingest_routers SET is_active=0 WHERE id=7",
    ):
        db.execute("SAVEPOINT issue_change")
        db.execute(change)
        assert db.execute(issue,issue_args).rowcount==0, change
        db.execute("ROLLBACK TO issue_change")
        db.execute("RELEASE issue_change")
    for tenant, paused in (("fixture-tenant",1),("foreign-tenant",0)):
        db.execute("INSERT INTO router_maintenance_policies VALUES(3,?,?)",(tenant,paused))
        assert db.execute(issue,issue_args).rowcount==0
        db.execute("DELETE FROM router_maintenance_policies")
    assert db.execute(issue,issue_args).rowcount==1
    assert db.execute(issue,issue_args).rowcount==0
    assert db.execute(issue,["9"*64,*issue_args[1:]]).rowcount==0
    assert db.execute("SELECT token_hash,binding_json,authorized_at FROM mikrotik_oracle_command_delivery").fetchone()==("e"*64,binding,None)
    assert db.execute(check,authorize_args).fetchone()==(1,)
    db.execute("ROLLBACK TO exact_issue")
    db.execute("RELEASE exact_issue")
    # Synthetic expired/future issuance, with all immutable triggers intact.
    for offset in ("-3 minutes","+1 minute"):
        db.execute("SAVEPOINT expired_delivery")
        db.execute("DELETE FROM mikrotik_dispatch_locks WHERE customer_id=1")
        db.execute("INSERT INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json,issued_at) VALUES(?,?,?,datetime('now',?))",("a"*64,"e"*64,binding,offset))
        assert db.execute(authorize,authorize_args).rowcount==0, offset
        assert db.execute(check,authorize_args).fetchone() is None, offset
        db.execute("ROLLBACK TO expired_delivery")
        db.execute("RELEASE expired_delivery")
    db.execute("INSERT INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json) VALUES(?,?,?)",("a"*64,"e"*64,binding))
    assert db.execute(insert,["verified",*auth_args,"verified"]).rowcount==0
    # Exact failure/uncertainty before consume closes the reservation without
    # granting a permit. Uncertainty must remain fenced even after remapping.
    for outcome in ("rejected_before_write","write_outcome_unconfirmed"):
        db.execute("SAVEPOINT preconsume_receipt")
        db.execute("DELETE FROM mikrotik_dispatch_locks WHERE customer_id=1")
        assert db.execute(insert,[outcome,*auth_args,outcome]).rowcount==1
        assert db.execute(read,auth_args).fetchone()==(outcome,)
        assert db.execute(unconsumed,auth_args).fetchone()==(("rejected_before_write",) if outcome=="rejected_before_write" else None)
        for index in range(len(auth_args)):
            wrong=auth_args.copy()
            wrong[index]="wrong"
            assert db.execute(unconsumed,wrong).fetchone() is None
        assert db.execute(authorize,authorize_args).rowcount==0
        assert db.execute(check,authorize_args).fetchone() is None
        assert db.execute(insert,[outcome,*auth_args,outcome]).rowcount==0
        assert db.execute(insert,["verified",*auth_args,"verified"]).rowcount==0
        assert db.execute(read,auth_args).fetchone()==(outcome,)
        assert db.execute("SELECT authorized_at FROM mikrotik_oracle_command_delivery").fetchone()==(None,)
        db.execute("ROLLBACK TO preconsume_receipt")
        db.execute("RELEASE preconsume_receipt")
    blocked("UPDATE mikrotik_oracle_command_delivery SET token_hash=?",("f"*64,))
    blocked("DELETE FROM mikrotik_oracle_command_delivery")
    blocked("INSERT OR REPLACE INTO mikrotik_oracle_command_delivery(attempt,token_hash,binding_json) VALUES(?,?,?)",("a"*64,"e"*64,binding))
    assert db.execute(authorize,authorize_args).rowcount==0
    db.execute("DELETE FROM mikrotik_dispatch_locks WHERE customer_id=1")
    assert db.execute(check,authorize_args).fetchone()==(1,)
    for tenant, paused in (("fixture-tenant",1),("foreign-tenant",0)):
        db.execute("INSERT INTO router_maintenance_policies VALUES(3,?,?)",(tenant,paused))
        assert db.execute(check,authorize_args).fetchone() is None
        assert db.execute(authorize,authorize_args).rowcount==0
        db.execute("DELETE FROM router_maintenance_policies")
    assert db.execute("SELECT authorized_at FROM mikrotik_oracle_command_delivery").fetchone()==(None,)
    for index in range(len(authorize_args)):
        wrong=authorize_args.copy()
        wrong[index]="wrong"
        assert db.execute(authorize,wrong).rowcount==0
        assert db.execute(check,wrong).fetchone() is None
    for change in (
        "UPDATE settings SET value='revoked' WHERE key='approval'",
        "UPDATE settings SET value='changed' WHERE key='test'",
        "UPDATE settings SET value='changed' WHERE key='management'",
        "UPDATE settings SET value='changed' WHERE key='registration'",
        "UPDATE staff SET is_active=0 WHERE id=11",
        "INSERT INTO hrm_staff_account_controls VALUES(11,0,0)",
        "INSERT INTO hrm_staff_account_controls VALUES(11,1,9999999999999)",
        "DELETE FROM staff_branch_scopes",
        "DELETE FROM role_permissions WHERE permission_id=2",
        "INSERT INTO hrm_staff_permission_overrides VALUES(11,1,0)",
        "UPDATE customer_connection_control SET version=7 WHERE customer_id=1",
        "UPDATE customer_connection_control SET desired_state='on' WHERE customer_id=1",
        "UPDATE customer_connection_control SET requested_by_staff_id=12 WHERE customer_id=1",
        "UPDATE customer_connection_control SET retry_count=1 WHERE customer_id=1",
        "UPDATE customer_connection_control SET sync_state='failed' WHERE customer_id=1",
        "UPDATE customers SET username='other' WHERE id=1",
        "UPDATE customers SET archived_at='now' WHERE id=1",
        "UPDATE customers SET mikrotik_router_id=8 WHERE id=1",
        "UPDATE erp_mikrotik_routers SET pop_id=99 WHERE id=3",
        "UPDATE network_ingest_routers SET is_active=0 WHERE id=7",
        "INSERT INTO network_ingest_routers VALUES(6,3,1)",
        "INSERT INTO customer_network_devices VALUES(1,8,'active')",
        "UPDATE customers SET username='fixture-user' WHERE id=2",
    ):
        db.execute("SAVEPOINT prewrite_change")
        db.execute(change)
        assert db.execute(authorize,authorize_args).rowcount==0, change
        assert db.execute(check,authorize_args).fetchone() is None, change
        assert db.execute("SELECT authorized_at FROM mikrotik_oracle_command_delivery").fetchone()==(None,)
        db.execute("ROLLBACK TO prewrite_change")
        db.execute("RELEASE prewrite_change")
    # Even supplying the latest raw setting values cannot reauthorize an old
    # reservation with a different exact snapshot. The caller computes the
    # fingerprint from the four raw settings, never from the host request.
    db.execute("SAVEPOINT restage_snapshot")
    db.execute("UPDATE settings SET value='new approval' WHERE key='approval'")
    restaged=authorize_args.copy()
    restaged[6]="9"*64
    restaged[-1]="new approval"
    assert db.execute(authorize,restaged).rowcount==0
    db.execute("ROLLBACK TO restage_snapshot")
    db.execute("RELEASE restage_snapshot")
    assert db.execute(authorize,authorize_args).rowcount==1
    assert db.execute(authorize,authorize_args).rowcount==0, "lost authorize response must not reissue permission"
    saved_permit=db.execute("SELECT authorized_at FROM mikrotik_oracle_command_delivery").fetchone()
    assert saved_permit[0] is not None
    assert db.execute(check,authorize_args).fetchone()==(1,)
    assert db.execute(check,authorize_args).fetchone()==(1,)
    assert db.execute("SELECT authorized_at FROM mikrotik_oracle_command_delivery").fetchone()==saved_permit
    db.execute("SAVEPOINT revoked_after_permit")
    db.execute("UPDATE settings SET value='revoked' WHERE key='approval'")
    assert db.execute(check,authorize_args).fetchone() is None
    db.execute("ROLLBACK TO revoked_after_permit")
    db.execute("RELEASE revoked_after_permit")
    blocked("UPDATE mikrotik_oracle_command_delivery SET authorized_at=datetime('now')")
    for index in range(len(auth_args)):
        wrong=auth_args.copy()
        wrong[index]=99 if isinstance(wrong[index],int) else "wrong"
        assert db.execute(insert,["verified",*wrong,"verified"]).rowcount==0
        assert db.execute(read,wrong).fetchone() is None
    assert db.execute(insert,["verified",*auth_args,"verified"]).rowcount==1
    assert db.execute(read,auth_args).fetchone()==("verified",)
    assert db.execute(check,authorize_args).fetchone() is None
    assert db.execute(insert,["verified",*auth_args,"verified"]).rowcount==0
    assert db.execute(insert,["write_outcome_unconfirmed",*auth_args,"write_outcome_unconfirmed"]).rowcount==0
    assert db.execute(read,auth_args).fetchone()==("verified",)
    db.execute("UPDATE settings SET value='rotated' WHERE key='registration'")
    assert db.execute(read,auth_args).fetchone() is None
    db.execute("ROLLBACK TO delivery_receipt")
    db.execute("RELEASE delivery_receipt")
    # Verify the success transition atomically and undo the synthetic result.
    db.execute("SAVEPOINT verified_receipt")
    seed_consumed_permit()
    db.execute(receipt_sql,receipt_args[:-1]+["verified"])
    assert db.execute("SELECT status,last_error FROM mikrotik_agent_commands WHERE id=?", (owned[0],)).fetchone()==("completed",None)
    assert db.execute("SELECT outcome,projection_state FROM mikrotik_oracle_command_attempts").fetchone()==("verified","applied")
    assert db.execute("SELECT sync_state,last_synced_state,last_attempt_router_id,retry_count,next_retry_at,last_error FROM customer_connection_control WHERE customer_id=1").fetchone()==("synced","off",7,0,None,None)
    assert db.execute("SELECT action,router_id FROM customer_connection_control_audit WHERE customer_id=1 ORDER BY id DESC LIMIT 1").fetchone()==("synced",7)
    db.execute("ROLLBACK TO verified_receipt")
    db.execute("RELEASE verified_receipt")
    receipt_args[-1]="write_outcome_unconfirmed"
    db.execute(receipt_sql,receipt_args)
    assert db.execute("SELECT status,last_error FROM mikrotik_agent_commands WHERE id=?", (owned[0],)).fetchone()==("failed","write_outcome_unconfirmed")
    assert db.execute("SELECT outcome,projection_state FROM mikrotik_oracle_command_attempts").fetchone()==("write_outcome_unconfirmed","applied")
    assert db.execute("SELECT sync_state,last_synced_state,last_attempt_router_id,retry_count,next_retry_at,last_error FROM customer_connection_control WHERE customer_id=1").fetchone()==("failed",None,7,1,None,"write_outcome_unconfirmed")
    assert db.execute("SELECT action,router_id,detail FROM customer_connection_control_audit WHERE customer_id=1 ORDER BY id DESC LIMIT 1").fetchone()==("failed",7,"write_outcome_unconfirmed")
    blocked("UPDATE mikrotik_oracle_command_attempts SET projection_state='stale'")
    blocked(receipt_sql,receipt_args)
    blocked(receipt_sql.replace("INSERT INTO","INSERT OR REPLACE INTO"),receipt_args)
    blocked("UPDATE mikrotik_oracle_command_receipts SET outcome='verified'")
    blocked("DELETE FROM mikrotik_oracle_command_receipts")
    blocked("UPDATE mikrotik_oracle_command_attempts SET outcome='verified',outcome_at=datetime('now')")
    blocked("UPDATE mikrotik_agent_commands SET status='failed' WHERE id=?", (owned[0],))
    # The unresolved attempt also fences a new legacy enqueue after remap.
    db.execute("UPDATE customers SET mikrotik_router_id=8 WHERE id=1")
    assert db.execute("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(8,1,'sync','pending')").rowcount==0
    # Unrelated legacy commands remain writable. A mixed bulk enqueue must
    # skip the unresolved Oracle customer but still enqueue another customer.
    db.execute("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(8,1,'sync','pending'),(8,2,'sync','pending')")
    assert db.execute("SELECT COUNT(*) FROM mikrotik_agent_commands WHERE router_id=8 AND customer_id=1").fetchone()[0]==0
    assert db.execute("SELECT COUNT(*) FROM mikrotik_agent_commands WHERE router_id=8 AND customer_id=2").fetchone()[0]==1
    db.execute("DELETE FROM mikrotik_agent_commands WHERE router_id=8 AND customer_id=2")
    assert reserve(p0="f"*64,p1=8,p2=9,p11=8,p12=8,p22=8,p23=9)==0
    assert db.execute("SELECT * FROM mikrotik_agent_commands WHERE customer_id=2").fetchone()==legacy
    assert db.execute("UPDATE mikrotik_agent_commands SET status='completed' WHERE customer_id=2").rowcount==1
    assert db.execute("SELECT count(*) FROM mikrotik_oracle_command_attempts").fetchone()[0]==1
    print("PASS: draft Oracle atomic fresh queue admission, exact scope, immutable ownership, uncertain replay lock and legacy preservation")

if __name__ == "__main__":
    main()
    verify_oracle_attempt_reservation()

