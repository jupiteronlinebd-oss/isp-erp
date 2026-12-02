-- On-demand customer CPE support. Device execution stays in collector_host_actions.
-- No router schedules, recurring collection, or changes to existing credentials.
CREATE TABLE IF NOT EXISTS customer_router_support_settings (
 tenant_id TEXT PRIMARY KEY,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 concurrency INTEGER NOT NULL DEFAULT 2 CHECK(concurrency BETWEEN 1 AND 10),
 batch_size INTEGER NOT NULL DEFAULT 25 CHECK(batch_size BETWEEN 1 AND 1000),
 job_ttl_seconds INTEGER NOT NULL DEFAULT 600 CHECK(job_ttl_seconds BETWEEN 60 AND 3600),
 batch_window_seconds INTEGER NOT NULL DEFAULT 3600 CHECK(batch_window_seconds BETWEEN 300 AND 86400),
 revision INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS customer_router_support_connectors (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
 node_id TEXT NOT NULL, acs_url TEXT NOT NULL, credentials_ciphertext TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), revision INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,node_id) REFERENCES collector_hosts(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS customer_router_support_profiles (
 tenant_id TEXT NOT NULL, inventory_id INTEGER NOT NULL REFERENCES customer_network_devices(id),
 customer_id INTEGER NOT NULL REFERENCES customers(id), connector_id TEXT NOT NULL,
 acs_device_id TEXT NOT NULL, expected_serial TEXT NOT NULL, expected_manufacturer TEXT NOT NULL,
 expected_product_class TEXT NOT NULL DEFAULT '', ssid_path TEXT NOT NULL DEFAULT '', password_path TEXT NOT NULL DEFAULT '',
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), revision INTEGER NOT NULL DEFAULT 1,
 verified_at TEXT, verified_connector_revision INTEGER, capabilities TEXT NOT NULL DEFAULT '{}',
 last_evidence TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,inventory_id),
 UNIQUE(tenant_id,connector_id,acs_device_id),
 FOREIGN KEY(tenant_id,connector_id) REFERENCES customer_router_support_connectors(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS customer_router_support_batches (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, staff_id INTEGER NOT NULL REFERENCES staff(id),
 operation TEXT NOT NULL CHECK(operation IN ('cpe-inspect','cpe-reboot','cpe-wifi')),
 selection_json TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'preview' CHECK(state IN ('preview','queued','cancelled','expired')),
 target_count INTEGER NOT NULL DEFAULT 0, total_count INTEGER NOT NULL DEFAULT 0,
 settings_revision INTEGER NOT NULL, desired_ciphertext TEXT,
 created_ms INTEGER NOT NULL, preview_expires_ms INTEGER NOT NULL, job_expires_ms INTEGER,
 queued_ms INTEGER, PRIMARY KEY(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS customer_router_support_targets (
 tenant_id TEXT NOT NULL, batch_id TEXT NOT NULL, inventory_id INTEGER NOT NULL,
 customer_id INTEGER NOT NULL, profile_revision INTEGER NOT NULL, connector_id TEXT NOT NULL,
 connector_revision INTEGER NOT NULL, node_id TEXT NOT NULL,
 branch_id INTEGER, pop_id INTEGER, action_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,batch_id,inventory_id), UNIQUE(tenant_id,action_id),
 FOREIGN KEY(tenant_id,batch_id) REFERENCES customer_router_support_batches(tenant_id,id),
 FOREIGN KEY(tenant_id,inventory_id) REFERENCES customer_router_support_profiles(tenant_id,inventory_id)
);
-- Metadata for the canonical, leased Collector action; this is not a second queue.
CREATE TABLE IF NOT EXISTS customer_router_support_tasks (
 tenant_id TEXT NOT NULL, action_id TEXT NOT NULL, batch_id TEXT NOT NULL,
 inventory_id INTEGER NOT NULL, result_state TEXT, evidence_json TEXT, dispatch_json TEXT,
 authorized_ms INTEGER, finished_ms INTEGER,
 PRIMARY KEY(tenant_id,action_id),
 FOREIGN KEY(tenant_id,action_id) REFERENCES collector_host_actions(tenant_id,id),
 FOREIGN KEY(tenant_id,batch_id,inventory_id) REFERENCES customer_router_support_targets(tenant_id,batch_id,inventory_id)
);
CREATE INDEX IF NOT EXISTS customer_router_support_profile_customer ON customer_router_support_profiles(tenant_id,customer_id,enabled);
CREATE INDEX IF NOT EXISTS customer_router_support_profile_connector ON customer_router_support_profiles(tenant_id,connector_id,enabled);
CREATE INDEX IF NOT EXISTS customer_router_support_batch_recent ON customer_router_support_batches(tenant_id,staff_id,created_ms DESC);
CREATE INDEX IF NOT EXISTS customer_router_support_task_batch ON customer_router_support_tasks(tenant_id,batch_id,inventory_id);
CREATE INDEX IF NOT EXISTS customer_router_support_task_inventory ON customer_router_support_tasks(tenant_id,inventory_id,action_id);
CREATE INDEX IF NOT EXISTS customer_router_support_target_action ON customer_router_support_targets(tenant_id,action_id);
-- Snapshots cannot be rebound after preview. Changing a profile invalidates the snapshot.
CREATE TRIGGER IF NOT EXISTS customer_router_support_target_immutable BEFORE UPDATE ON customer_router_support_targets
BEGIN SELECT RAISE(ABORT,'CPE preview targets are immutable'); END;
CREATE TRIGGER IF NOT EXISTS customer_router_support_target_no_delete BEFORE DELETE ON customer_router_support_targets
BEGIN SELECT RAISE(ABORT,'CPE preview targets are immutable'); END;
