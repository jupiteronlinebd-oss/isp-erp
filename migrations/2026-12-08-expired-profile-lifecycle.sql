-- Optional operational policy. A missing row means OFF; selecting a profile alone never
-- enables automation. This does not modify billing or existing router records.
CREATE TABLE IF NOT EXISTS billing_expired_profile_controls (
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 profile_name TEXT NOT NULL,
 pool_name TEXT NOT NULL,
 network_guide_json TEXT CHECK(network_guide_json IS NULL OR json_valid(network_guide_json)),
 updated_by_staff_id INTEGER NOT NULL REFERENCES staff(id),
 updated_at_ms INTEGER NOT NULL,
 receipt_guard INTEGER NOT NULL DEFAULT 1 CHECK(receipt_guard=1),
 write_receipt_id TEXT,
 scan_after_customer_id INTEGER NOT NULL DEFAULT 0 CHECK(scan_after_customer_id>=0),
 scan_checked_at_ms INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,router_id),
 CHECK(enabled=0 OR network_guide_json IS NOT NULL)
);

-- Nonfinancial intent/receipt history for the existing Router Agent sync queue.
CREATE TABLE IF NOT EXISTS customer_expired_profile_leases (
 id TEXT PRIMARY KEY NOT NULL,
 tenant_id TEXT NOT NULL,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 username TEXT NOT NULL CHECK(length(username) BETWEEN 1 AND 128),
 control_version INTEGER NOT NULL CHECK(control_version>=0),
 normal_profile TEXT NOT NULL CHECK(length(normal_profile) BETWEEN 1 AND 128),
 policy_revision INTEGER NOT NULL,
 restricted_profile TEXT NOT NULL CHECK(length(restricted_profile) BETWEEN 1 AND 128),
 pool_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','restricted','restoring','restored','review')),
 reason TEXT NOT NULL DEFAULT 'Waiting for the actual router profile acknowledgement',
 apply_command_id INTEGER REFERENCES mikrotik_agent_commands(id),
 restore_command_id INTEGER REFERENCES mikrotik_agent_commands(id),
 delivery_command_id INTEGER REFERENCES mikrotik_agent_commands(id),
 delivery_profile TEXT,
 delivery_enabled INTEGER CHECK(delivery_enabled IN (0,1) OR delivery_enabled IS NULL),
 delivery_control_version INTEGER,
 queue_request_id TEXT,
 write_receipt_id TEXT,
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 last_attempt_ms INTEGER NOT NULL DEFAULT 0,
 checked_at_ms INTEGER NOT NULL DEFAULT 0,
 created_at_ms INTEGER NOT NULL,
 updated_at_ms INTEGER NOT NULL,
 receipt_guard INTEGER NOT NULL DEFAULT 1 CHECK(receipt_guard=1)
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_expired_profile_open
 ON customer_expired_profile_leases(tenant_id,customer_id) WHERE status<>'restored';
CREATE INDEX IF NOT EXISTS customer_expired_profile_reconcile
 ON customer_expired_profile_leases(tenant_id,status,checked_at_ms);
CREATE TRIGGER IF NOT EXISTS customer_expired_profile_identity_immutable
 BEFORE UPDATE OF id,tenant_id,customer_id,router_id,username,control_version,normal_profile,policy_revision,restricted_profile,pool_name,created_at_ms
 ON customer_expired_profile_leases
 BEGIN SELECT RAISE(ABORT,'Expired profile lease identity is immutable'); END;
CREATE TRIGGER IF NOT EXISTS customer_expired_profile_history_retained
 BEFORE DELETE ON customer_expired_profile_leases
 BEGIN SELECT RAISE(ABORT,'Retain expired profile lifecycle history'); END;
CREATE TRIGGER IF NOT EXISTS customer_expired_profile_state_guard
 BEFORE UPDATE OF status ON customer_expired_profile_leases
 WHEN NOT (OLD.status=NEW.status
  OR (OLD.status IN ('queued','restricted') AND NEW.status IN ('restricted','restoring','review'))
  OR (OLD.status='restoring' AND NEW.status IN ('restored','review')))
 BEGIN SELECT RAISE(ABORT,'Invalid expired profile transition'); END;
