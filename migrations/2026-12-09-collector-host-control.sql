CREATE TABLE IF NOT EXISTS collector_hosts (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
 pop_id INTEGER NOT NULL REFERENCES pops(id), enrollment_hash TEXT, enrollment_until INTEGER NOT NULL,
 token_hash TEXT, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 last_seen_at TEXT, capabilities TEXT NOT NULL DEFAULT '[]', targets TEXT NOT NULL DEFAULT '[]', metrics TEXT,
 created_by INTEGER NOT NULL REFERENCES staff(id),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,name), UNIQUE(token_hash)
);
CREATE TABLE IF NOT EXISTS collector_maintenance_challenges (
 challenge_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, staff_id INTEGER NOT NULL REFERENCES staff(id),
 session_binding TEXT NOT NULL, action_binding TEXT NOT NULL, account_fence TEXT NOT NULL, expires_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS collector_challenges_expiry ON collector_maintenance_challenges(expires_ms);
CREATE TABLE IF NOT EXISTS collector_vault_downloads (
 token_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, staff_id INTEGER NOT NULL REFERENCES staff(id),
 session_binding TEXT NOT NULL, archive_day TEXT NOT NULL, expires_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS collector_host_actions (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, node_id TEXT NOT NULL, operation TEXT NOT NULL, target TEXT NOT NULL,
 staff_id INTEGER NOT NULL REFERENCES staff(id), created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','passed','failed','expired')),
 lease TEXT, result TEXT, PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,node_id) REFERENCES collector_hosts(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS collector_actions_poll ON collector_host_actions(tenant_id,node_id,status,created_ms);
CREATE INDEX IF NOT EXISTS collector_ping_ingest ON network_router_ping_samples(router_id,received_at DESC);
CREATE INDEX IF NOT EXISTS collector_traffic_ingest ON network_traffic_samples(router_id,received_at DESC);
CREATE INDEX IF NOT EXISTS collector_link_ingest ON network_router_link_events(router_id,received_at DESC);
CREATE INDEX IF NOT EXISTS collector_accounting_ingest ON network_accounting_events(router_id,received_at DESC);
CREATE TABLE IF NOT EXISTS collector_host_audit (
 seq INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL, node_id TEXT NOT NULL, action_id TEXT,
 actor_id INTEGER, event TEXT NOT NULL, stamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS collector_host_audit_no_edit BEFORE UPDATE ON collector_host_audit
BEGIN SELECT RAISE(ABORT,'immutable host action'); END;
CREATE TRIGGER IF NOT EXISTS collector_host_audit_no_delete BEFORE DELETE ON collector_host_audit
BEGIN SELECT RAISE(ABORT,'immutable host action'); END;
CREATE TRIGGER IF NOT EXISTS collector_host_enrolled AFTER UPDATE OF token_hash ON collector_hosts
WHEN OLD.token_hash IS NULL AND NEW.token_hash IS NOT NULL
BEGIN INSERT INTO collector_host_audit(tenant_id,node_id,event) VALUES(NEW.tenant_id,NEW.id,'host.enrolled'); END;
CREATE TRIGGER IF NOT EXISTS collector_host_authorized AFTER INSERT ON collector_hosts
BEGIN INSERT INTO collector_host_audit(tenant_id,node_id,actor_id,event) VALUES(NEW.tenant_id,NEW.id,NEW.created_by,'host.authorized'); END;
CREATE TRIGGER IF NOT EXISTS collector_host_disabled AFTER UPDATE OF enabled ON collector_hosts WHEN NEW.enabled<>OLD.enabled
BEGIN INSERT INTO collector_host_audit(tenant_id,node_id,event) VALUES(NEW.tenant_id,NEW.id,'host.enabled.changed'); END;
CREATE TRIGGER IF NOT EXISTS collector_action_created AFTER INSERT ON collector_host_actions
BEGIN INSERT INTO collector_host_audit(tenant_id,node_id,action_id,actor_id,event) VALUES(NEW.tenant_id,NEW.node_id,NEW.id,NEW.staff_id,NEW.operation||'.requested'); END;
CREATE TRIGGER IF NOT EXISTS collector_action_transition AFTER UPDATE OF status ON collector_host_actions WHEN NEW.status<>OLD.status
BEGIN INSERT INTO collector_host_audit(tenant_id,node_id,action_id,actor_id,event) VALUES(NEW.tenant_id,NEW.node_id,NEW.id,NEW.staff_id,NEW.operation||'.'||NEW.status); END;
