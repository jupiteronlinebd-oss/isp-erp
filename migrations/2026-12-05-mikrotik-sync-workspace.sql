CREATE TABLE IF NOT EXISTS mikrotik_sync_policy (
  tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
  revision INTEGER NOT NULL CHECK(revision>0), config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  PRIMARY KEY(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS mikrotik_sync_snapshots (
  tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
  generation TEXT NOT NULL, collected_at TEXT NOT NULL, transport TEXT NOT NULL,
  PRIMARY KEY(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS mikrotik_sync_objects (
  tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
  kind TEXT NOT NULL, name TEXT NOT NULL, profile TEXT, disabled INTEGER,
  generation TEXT NOT NULL, PRIMARY KEY(tenant_id,router_id,kind,name)
);
CREATE TABLE IF NOT EXISTS mikrotik_sync_mappings (
  tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
  kind TEXT NOT NULL, name TEXT NOT NULL, package_id INTEGER NOT NULL REFERENCES packages(id),
  PRIMARY KEY(tenant_id,router_id,kind,name)
);
CREATE TABLE IF NOT EXISTS mikrotik_sync_cancellations (
  tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL, command_id INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,router_id,command_id)
);
CREATE VIEW IF NOT EXISTS mikrotik_task_queue AS
 SELECT i.tenant_id,q.router_id,q.id,q.customer_id,q.operation,q.requested_at,q.claimed_at,q.completed_at,
 q.attempt_count,q.last_error,CASE WHEN x.command_id IS NOT NULL THEN 'cancelled' ELSE q.status END AS status
 FROM mikrotik_agent_commands q JOIN reseller_wallet_installation i ON i.singleton=1
 LEFT JOIN mikrotik_sync_cancellations x ON x.tenant_id=i.tenant_id AND x.router_id=q.router_id AND x.command_id=q.id;

CREATE TABLE IF NOT EXISTS mikrotik_sync_schedule (
 tenant_id TEXT NOT NULL,router_id INTEGER NOT NULL,next_due INTEGER NOT NULL,lease_token TEXT,
 PRIMARY KEY(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS mikrotik_sync_health (
 tenant_id TEXT NOT NULL,router_id INTEGER NOT NULL,mode TEXT NOT NULL,checked_at TEXT NOT NULL,
 status TEXT NOT NULL,identity TEXT,version TEXT,latency_ms INTEGER,detail TEXT,public_ip TEXT,tunnel_ip TEXT,
 PRIMARY KEY(tenant_id,router_id,mode)
);
CREATE TABLE IF NOT EXISTS mikrotik_sync_observations (
 tenant_id TEXT NOT NULL,router_id INTEGER NOT NULL,observed_at TEXT NOT NULL,active_pppoe INTEGER,
 PRIMARY KEY(tenant_id,router_id)
);

CREATE TABLE IF NOT EXISTS mikrotik_sync_imports (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 staff_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('pppoe','hotspot')), PRIMARY KEY(tenant_id,job_id)
);
-- Attach the observed protocol only to newly created rows in a MikroTik import.
-- The canonical importer resolves customer_id inside the same D1 transaction.
CREATE TRIGGER IF NOT EXISTS mikrotik_sync_import_protocol AFTER UPDATE OF customer_id ON client_import_results
WHEN NEW.decision='create' AND NEW.customer_id IS NOT NULL AND OLD.customer_id IS NULL AND EXISTS(
 SELECT 1 FROM mikrotik_sync_imports m JOIN client_import_jobs j ON j.tenant_id=m.tenant_id AND j.job_id=m.job_id AND j.staff_id=m.staff_id
 WHERE m.tenant_id=NEW.tenant_id AND m.job_id=NEW.job_id AND m.router_id=j.router_id)
BEGIN
 UPDATE customers SET protocol_type=(SELECT kind FROM mikrotik_sync_imports WHERE tenant_id=NEW.tenant_id AND job_id=NEW.job_id)
 WHERE id=NEW.customer_id AND mikrotik_router_id=(SELECT router_id FROM mikrotik_sync_imports WHERE tenant_id=NEW.tenant_id AND job_id=NEW.job_id)
 AND username=NEW.username;
END;

CREATE TABLE IF NOT EXISTS mikrotik_snmp_profiles (
 tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 endpoint TEXT NOT NULL, target TEXT NOT NULL, port INTEGER NOT NULL CHECK(port BETWEEN 1 AND 65535),
 module TEXT NOT NULL, auth TEXT NOT NULL, identity TEXT NOT NULL, token_ciphertext TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), PRIMARY KEY(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS mikrotik_sync_monitor (
 tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 measurement TEXT NOT NULL CHECK(json_valid(measurement)), PRIMARY KEY(tenant_id,router_id)
);

CREATE TABLE IF NOT EXISTS mikrotik_managed_routers (
 tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL UNIQUE REFERENCES erp_mikrotik_routers(id),
 role TEXT NOT NULL CHECK(role IN ('Core','Branch','POP','Gateway')), endpoints_json TEXT NOT NULL CHECK(json_valid(endpoints_json)),
 revision INTEGER NOT NULL, last_operation TEXT NOT NULL, created_operation TEXT, PRIMARY KEY(tenant_id,router_id), UNIQUE(tenant_id,created_operation)
);
CREATE TABLE IF NOT EXISTS mikrotik_router_enrollment (
 tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 telemetry_id INTEGER NOT NULL REFERENCES network_ingest_routers(id), ciphertext TEXT NOT NULL, PRIMARY KEY(tenant_id,router_id)
);

CREATE TABLE IF NOT EXISTS mikrotik_neighbor_state (
 tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 generation TEXT, observed_at TEXT, last_attempt TEXT NOT NULL, available INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS mikrotik_neighbors (
 tenant_id TEXT NOT NULL, router_id INTEGER NOT NULL, link_key TEXT NOT NULL, generation TEXT NOT NULL,
 details TEXT NOT NULL CHECK(json_valid(details)), PRIMARY KEY(tenant_id,router_id,link_key)
);
