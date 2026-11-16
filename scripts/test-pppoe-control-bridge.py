"""Regression checks for Client ON/OFF → Router Agent → verified ACK.

No network calls, production database access, router writes or test accounts.
Run: python scripts/test-pppoe-control-bridge.py
"""
from pathlib import Path
import sqlite3
import re

root = Path(__file__).resolve().parents[1]
worker = (root / "workers" / "app.ts").read_text(encoding="utf8")
agent = (root / "workers" / "lib" / "mikrotik-agent.ts").read_text(encoding="utf8")
installer = (root / "app" / "lib" / "mikrotik-router-agent-installer.ts").read_text(encoding="utf8")
editor = (root / "app" / "routes" / "customers.$customerId.edit.tsx").read_text(encoding="utf8")
migration = (root / "migrations" / "2026-11-13_customer_connection_queue.sql").read_text(encoding="utf8")

# The staff switch queues the new agent without replacing the older CGNAT path.
assert "requestConnection(env.DB,customerId" in worker
assert "enqueueMikrotikAgentCommand(env.DB,mapping.router_id,customerId)" in worker
assert 'agentRouter?.connection_mode==="router_agent"' in worker
assert "pullConnectionCommands(env.DB,routerId)" in worker

# The agent uses the switch's version and exact username, and returns that version.
assert "LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id" in agent
assert "ctrl.version AS control_version" in agent
assert 'String(customer.control_username || "").trim() === username' in agent
assert "control_version: controlValid ? controlVersion : null" in agent
assert "requested_pppoe_username=? AND desired_state=?" in agent
assert "AND sync_state IN ('pending','failed')" in agent
assert "current.desired_state" not in agent or "controlState.desired_state" in agent
assert "NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands WHERE router_id=?" in agent

# RouterOS must actually drop active PPPoE sessions before saying OFF succeeded.
assert ':local controlVersion ($command->"control_version")' in installer
assert "control_version=$controlVersion;success=true" in installer
assert '[/ppp active get $liveId service]="pppoe"' in installer
assert "PPPoE session still active after disable" in installer
assert "Router PPPoE enabled state does not match requested state" in installer
assert 'agent_version' in installer and "1.20" in installer
assert "(resultEnabled || !resultOnline)" in agent

# Saving an edited PPP profile is followed by an outbound agent command.
assert "changes.mikrotik_profile || changes.package_id || changes.username" in editor
assert "INSERT OR IGNORE INTO mikrotik_agent_commands" in editor
assert "profileSynced" in agent
# OFF never needs the stored password: existing RouterOS /ppp secrets can
# be disabled even if the historical ERP encryption key is unusable.
# ON/new clients retain the ability to auto-provision with a decrypted password,
# while explicit password rotation must still fail closed.
assert "const forcePassword = Number(queued.force_password) === 1" in agent
assert "if (customer.pppoe_secret_ciphertext && (enabled || forcePassword))" in agent
assert "if (forcePassword) {" in agent
assert "PPPoE credential could not be decrypted for state sync" in agent
assert "enabled, force_password: forcePassword, control_version:" in agent

# Use the real additive migration and its triggers in an in-memory SQLite DB.
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,archived_at TEXT);
CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
INSERT INTO customers(id,username) VALUES(1,'test-pppoe');
INSERT INTO network_ingest_routers(id,mikrotik_router_id,is_active) VALUES(20,5,1);
""")
db.executescript(migration)
db.execute("""INSERT INTO customer_connection_control
 (customer_id,desired_state,version,requested_pppoe_username,sync_state)
 VALUES(1,'off',1,'test-pppoe','pending')""")

# The router was busy with V1 OFF when staff requested V2 ON.
db.execute("""UPDATE customer_connection_control SET version=2,desired_state='on',
 sync_state='pending' WHERE customer_id=1""")
ack = """UPDATE customer_connection_control SET sync_state='synced',last_attempt_at=datetime('now'),
 last_attempt_router_id=(SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1 ORDER BY id LIMIT 1),
 last_error=NULL,last_synced_at=datetime('now'),last_synced_state=desired_state,retry_count=0,next_retry_at=NULL
 WHERE customer_id=? AND version=? AND requested_pppoe_username=? AND desired_state=?
 AND sync_state IN ('pending','failed')"""
stale = db.execute(ack,(5,1,1,"test-pppoe","off"))
assert stale.rowcount == 0, "Old OFF ACK must never mark newer ON as Synced"
assert db.execute("SELECT sync_state FROM customer_connection_control WHERE customer_id=1").fetchone()[0] == "pending"

wrong_login = db.execute(ack,(5,1,2,"different-pppoe","on"))
assert wrong_login.rowcount == 0, "Wrong PPPoE username must not sync"

ok = db.execute(ack,(5,1,2,"test-pppoe","on"))
assert ok.rowcount == 1, "Matching v2 ON ACK must sync"
assert db.execute("SELECT sync_state,last_synced_state,last_attempt_router_id FROM customer_connection_control WHERE customer_id=1").fetchone() == ("synced","on",20)
actions = [row[0] for row in db.execute("SELECT action FROM customer_connection_control_audit ORDER BY id")]
assert actions == ["requested","requested","synced"], actions
# The agent may SELECT invoices/payments for safe auto-off eligibility.
# Only the existing, explicitly scoped PPPoE profile edit may update customers.
# No invoice, payment, or lifecycle mutation is permitted from this agent.
assert not re.search(
    r"\b(?:UPDATE|INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|REPLACE\s+INTO)\s+(?:invoices|payments)\b",
    agent, flags=re.IGNORECASE,
), "Router agent must never write invoices or payments"
assert not re.search(
    r"\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|REPLACE\s+INTO)\s+customers\b",
    agent, flags=re.IGNORECASE,
), "Router agent must never create or delete customer records"
customer_updates = re.findall(
    r"\bUPDATE\s+customers\s+SET\s+([a-z_]+)\s*=",
    agent, flags=re.IGNORECASE,
)
assert customer_updates and all(field.lower() == "mikrotik_profile" for field in customer_updates), (
    "Only the audited PPPoE profile column may be updated", customer_updates
)
# A Router Agent OFF must not require password decryption, and any ON
# decision must be initialized before a password is decrypted for it.
assert agent.index("const enabled = statusForcedOff ? false : controlValid") < agent.index(
    "if (customer.pppoe_secret_ciphertext && (enabled || forcePassword))"
)
assert "const statusForcedOff = " in agent or "const statusForcedOff =" in agent

# Phase 1 non-destructive lifecycle and billing regression guards.
edit = (root / "app" / "routes" / "customers.$customerId.edit.tsx").read_text(encoding="utf8")
billing_list = (root / "app" / "routes" / "billing-list.tsx").read_text(encoding="utf8")
toggle = (root / "app" / "components" / "customer-status-toggle.tsx").read_text(encoding="utf8")
assert '["inactive","left","blocked","suspended","terminated"].includes(accountStatus)' in agent, "Inactive/Left must force router OFF"
assert '["active","personal","free"].includes(accountStatus)' in agent, "Active/Personal/Free need router ON eligibility"
assert "changes.protocol_type || changes.status || encryptedSecret" in edit, "Status edits must enqueue Router Agent sync"
assert "INSERT OR IGNORE INTO mikrotik_agent_commands" in edit, "Router Agent sync must use existing command queue"
assert "INSERT INTO customer_audit_logs (customer_id,action,changes_json)" in edit, "Customer changes must remain audited"
assert "customer_left_history" in edit, "Left and recovery history must be retained"
assert 'if (!allowed || !["active", "inactive"].includes(status)) return null' in toggle, "Special statuses must not be quick-toggled"
assert 'normalized!=="active"&&normalized!=="inactive"' in billing_list, "Billing quick-toggle must protect special statuses"
assert billing_list.count('["personal","free"].includes(String(r.status||"").toLowerCase())?0:r.monthly_bill') >= 2, "CSV and Excel must export effective zero charge"
assert "FROM invoices i WHERE i.archived_at IS NULL" in billing_list, "Existing invoice history must drive due calculations"
assert "UPDATE invoices SET" not in edit and "DELETE FROM invoices" not in edit, "Profile edit must not rewrite invoice history"
assert "UPDATE payments SET" not in edit and "DELETE FROM payments" not in edit, "Profile edit must not rewrite payments"

print("PPPoE control bridge static and isolated SQL tests passed")
