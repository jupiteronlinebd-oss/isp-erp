-- Draft only: durable attempt ownership linked to the existing canonical queue.
-- Never apply or call the admission primitive until every legacy delivery/ACK
-- and direct write path excludes Oracle ownership. No pre-existing queue row
-- is adopted or changed by this migration.
CREATE TABLE IF NOT EXISTS mikrotik_oracle_command_attempts (
 attempt TEXT PRIMARY KEY NOT NULL CHECK(length(attempt)=64 AND attempt NOT GLOB '*[^0-9a-f]*'),
 command_id INTEGER UNIQUE REFERENCES mikrotik_agent_commands(id) ON DELETE RESTRICT,
 customer_id INTEGER NOT NULL CHECK(customer_id>0),
 router_id INTEGER NOT NULL CHECK(router_id>0),
 telemetry_router_id INTEGER NOT NULL CHECK(telemetry_router_id>0),
 control_version INTEGER NOT NULL CHECK(control_version>0),
 actor_staff_id INTEGER NOT NULL CHECK(actor_staff_id>0),
 branch_id INTEGER,
 pop_id INTEGER,
 desired_state TEXT NOT NULL CHECK(desired_state IN ('on','off')),
 pppoe_username TEXT NOT NULL CHECK(length(pppoe_username) BETWEEN 1 AND 128 AND trim(pppoe_username)=pppoe_username),
 generation TEXT NOT NULL CHECK(length(generation)=64 AND generation NOT GLOB '*[^0-9a-f]*'),
 revision TEXT NOT NULL CHECK(length(revision)=64 AND revision NOT GLOB '*[^0-9a-f]*'),
 test_revision TEXT NOT NULL CHECK(length(test_revision)=64 AND test_revision NOT GLOB '*[^0-9a-f]*'),
 grant_snapshot_hash TEXT NOT NULL CHECK(length(grant_snapshot_hash)=64 AND grant_snapshot_hash NOT GLOB '*[^0-9a-f]*'),
 reserved_at TEXT NOT NULL DEFAULT (datetime('now')),
 outcome TEXT CHECK(outcome IN ('verified','rejected_before_write','write_outcome_unconfirmed')),
 outcome_at TEXT,
 projection_state TEXT CHECK(projection_state IN ('applied','stale')),
 CHECK((outcome IS NULL)=(outcome_at IS NULL)),
 CHECK((outcome IS NULL)=(projection_state IS NULL))
);
-- An uncertain attempt blocks another command even after customer remapping.
CREATE UNIQUE INDEX IF NOT EXISTS idx_mikrotik_oracle_unresolved_customer
 ON mikrotik_oracle_command_attempts(customer_id)
 WHERE outcome IS NULL OR outcome='write_outcome_unconfirmed';
-- A terminal receipt is not permission to repeat the same operator intent.
CREATE UNIQUE INDEX IF NOT EXISTS idx_mikrotik_oracle_customer_version
 ON mikrotik_oracle_command_attempts(customer_id,control_version);
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_fresh_admission
 BEFORE INSERT ON mikrotik_oracle_command_attempts
 WHEN NEW.command_id IS NOT NULL OR NEW.outcome IS NOT NULL OR
 EXISTS(SELECT 1 FROM mikrotik_agent_commands WHERE customer_id=NEW.customer_id AND status IN ('pending','claimed'))
 BEGIN SELECT RAISE(ABORT,'Oracle attempt requires a fresh unowned command'); END;
-- A single SQLite statement admits the journal and creates exactly one fresh
-- canonical queue row. No legacy pending/expired claim is ever taken over.
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_reserve_command
 AFTER INSERT ON mikrotik_oracle_command_attempts
 BEGIN
 INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,force_password,status,claimed_at,attempt_count)
 VALUES(NEW.router_id,NEW.customer_id,'sync',0,'claimed',datetime('now'),1);
 UPDATE mikrotik_oracle_command_attempts SET command_id=last_insert_rowid() WHERE attempt=NEW.attempt;
 END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_attempt_immutable
 BEFORE UPDATE OF attempt,customer_id,router_id,telemetry_router_id,control_version,actor_staff_id,branch_id,pop_id,desired_state,pppoe_username,generation,revision,test_revision,grant_snapshot_hash,reserved_at
 ON mikrotik_oracle_command_attempts
 BEGIN SELECT RAISE(ABORT,'Oracle attempt binding is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_command_immutable
 BEFORE UPDATE OF command_id ON mikrotik_oracle_command_attempts
 WHEN OLD.command_id IS NOT NULL OR NEW.command_id IS NULL OR NOT EXISTS(
 SELECT 1 FROM mikrotik_agent_commands WHERE id=NEW.command_id AND customer_id=OLD.customer_id AND router_id=OLD.router_id AND status='claimed' AND attempt_count=1)
 BEGIN SELECT RAISE(ABORT,'Oracle queue ownership is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_outcome_immutable
 BEFORE UPDATE OF outcome,outcome_at,projection_state ON mikrotik_oracle_command_attempts
 WHEN OLD.outcome IS NOT NULL OR NEW.outcome IS NULL OR NEW.outcome_at IS NULL OR NEW.projection_state IS NULL
 BEGIN SELECT RAISE(ABORT,'Oracle terminal outcome is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_attempt_retain
 BEFORE DELETE ON mikrotik_oracle_command_attempts
 BEGIN SELECT RAISE(ABORT,'Oracle attempt requires explicit reconciliation'); END;

-- An immutable, credential-free receipt for the existing owned queue row.
-- Only a future authenticated exact-attempt ACK handler may insert it.
CREATE TABLE IF NOT EXISTS mikrotik_oracle_command_receipts (
 attempt TEXT PRIMARY KEY NOT NULL REFERENCES mikrotik_oracle_command_attempts(attempt) ON DELETE RESTRICT,
 command_id INTEGER NOT NULL UNIQUE,
 customer_id INTEGER NOT NULL,
 router_id INTEGER NOT NULL,
 telemetry_router_id INTEGER NOT NULL,
 control_version INTEGER NOT NULL,
 generation TEXT NOT NULL,
 revision TEXT NOT NULL,
 test_revision TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('verified','rejected_before_write','write_outcome_unconfirmed')),
 recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_receipt_validate
 BEFORE INSERT ON mikrotik_oracle_command_receipts
 WHEN EXISTS(SELECT 1 FROM mikrotik_oracle_command_receipts WHERE attempt=NEW.attempt OR command_id=NEW.command_id)
 OR NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a JOIN mikrotik_agent_commands q ON q.id=a.command_id
 WHERE a.attempt=NEW.attempt AND a.command_id=NEW.command_id AND a.customer_id=NEW.customer_id
 AND a.router_id=NEW.router_id AND a.telemetry_router_id=NEW.telemetry_router_id AND a.control_version=NEW.control_version
 AND a.generation=NEW.generation AND a.revision=NEW.revision AND a.test_revision=NEW.test_revision
 AND a.outcome IS NULL AND q.customer_id=a.customer_id AND q.router_id=a.router_id AND q.status='claimed')
 BEGIN SELECT RAISE(ABORT,'Oracle receipt requires exact unresolved attempt'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_receipt_update
 BEFORE UPDATE ON mikrotik_oracle_command_receipts
 BEGIN SELECT RAISE(ABORT,'Oracle receipt is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_receipt_delete
 BEFORE DELETE ON mikrotik_oracle_command_receipts
 BEGIN SELECT RAISE(ABORT,'Oracle receipt is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_outcome_requires_receipt
 BEFORE UPDATE OF outcome,outcome_at,projection_state ON mikrotik_oracle_command_attempts
 WHEN NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_receipts r WHERE r.attempt=OLD.attempt AND r.outcome=NEW.outcome AND r.recorded_at=NEW.outcome_at)
 BEGIN SELECT RAISE(ABORT,'Oracle outcome requires exact receipt'); END;
-- Receipt insertion, immutable outcome and terminal queue state commit in one
-- SQLite statement. Unknown write outcomes remain permanently fenced.
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_receipt_commit
 AFTER INSERT ON mikrotik_oracle_command_receipts
 BEGIN
 -- A historical receipt is retained even if the current customer or router
 -- changed. Only a still-exact current operator intent can change its UI state.
 -- The existing control audit trigger records the projection in this transaction.
 UPDATE customer_connection_control SET
 sync_state=CASE WHEN NEW.outcome='verified' THEN 'synced' ELSE 'failed' END,
 last_attempt_at=NEW.recorded_at,last_attempt_router_id=NEW.telemetry_router_id,
 last_error=CASE WHEN NEW.outcome='verified' THEN NULL ELSE NEW.outcome END,
 last_synced_at=CASE WHEN NEW.outcome='verified' THEN NEW.recorded_at ELSE last_synced_at END,
 last_synced_state=CASE WHEN NEW.outcome='verified' THEN desired_state ELSE last_synced_state END,
 retry_count=CASE WHEN NEW.outcome='verified' THEN 0 ELSE retry_count+1 END,next_retry_at=NULL
 WHERE customer_id=NEW.customer_id AND version=NEW.control_version AND sync_state IN ('pending','failed')
 AND EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a JOIN customers c ON c.id=a.customer_id
 LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=a.router_id
 WHERE a.attempt=NEW.attempt AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe'
 AND trim(c.username)=a.pppoe_username AND customer_connection_control.requested_pppoe_username=a.pppoe_username
 AND customer_connection_control.desired_state=a.desired_state AND customer_connection_control.requested_by_staff_id=a.actor_staff_id
 AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=a.router_id AND r.is_active=1
 AND r.branch_id IS a.branch_id AND r.pop_id IS a.pop_id
 AND a.telemetry_router_id=(SELECT min(t.id) FROM network_ingest_routers t WHERE t.mikrotik_router_id=r.id AND t.is_active=1)
 AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>a.router_id)
 AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND lower(trim(other.username))=lower(trim(c.username))));
 UPDATE mikrotik_oracle_command_attempts SET outcome=NEW.outcome,outcome_at=NEW.recorded_at,
 projection_state=CASE WHEN changes()=1 THEN 'applied' ELSE 'stale' END WHERE attempt=NEW.attempt AND outcome IS NULL;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Oracle outcome transition failed') END;
 UPDATE mikrotik_agent_commands SET status=CASE WHEN NEW.outcome='verified' THEN 'completed' ELSE 'failed' END,
 completed_at=NEW.recorded_at,last_error=CASE WHEN NEW.outcome='verified' THEN NULL ELSE NEW.outcome END
 WHERE id=NEW.command_id AND status='claimed';
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Oracle queue transition failed') END;
 END;

-- A legacy writer can never perform the terminal transition: the receipt
-- and outcome exist together only inside the receipt insertion statement.
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_owned_queue_update
 BEFORE UPDATE ON mikrotik_agent_commands
 WHEN EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.command_id=OLD.id)
 AND NOT (OLD.status='claimed' AND NEW.id=OLD.id AND NEW.customer_id=OLD.customer_id AND NEW.router_id=OLD.router_id
 AND NEW.operation=OLD.operation AND NEW.force_password IS OLD.force_password AND NEW.claimed_at IS OLD.claimed_at AND NEW.attempt_count=OLD.attempt_count
 AND EXISTS(SELECT 1 FROM mikrotik_oracle_command_receipts r JOIN mikrotik_oracle_command_attempts a ON a.attempt=r.attempt
 WHERE r.command_id=OLD.id AND a.outcome=r.outcome AND a.outcome_at=r.recorded_at
 AND NEW.status=CASE WHEN r.outcome='verified' THEN 'completed' ELSE 'failed' END
 AND NEW.completed_at=r.recorded_at AND NEW.last_error IS CASE WHEN r.outcome='verified' THEN NULL ELSE r.outcome END))
 BEGIN SELECT RAISE(ABORT,'Oracle-owned queue row requires exact attempt ACK'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_owned_queue_delete
 BEFORE DELETE ON mikrotik_agent_commands
 WHEN EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.command_id=OLD.id)
 BEGIN SELECT RAISE(ABORT,'Oracle-owned queue row requires reconciliation'); END;
-- The only exception is the fresh reservation trigger's own insert, while
-- its journal row has no command_id, inside the same SQLite statement.
-- Ignore unrelated legacy enqueue attempts for an unresolved customer so
-- a bulk legacy enqueue can still service other customers.
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_fence_new_queue
 BEFORE INSERT ON mikrotik_agent_commands
 WHEN EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.customer_id=NEW.customer_id AND (a.outcome IS NULL OR a.outcome='write_outcome_unconfirmed'))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.customer_id=NEW.customer_id AND a.router_id=NEW.router_id AND a.command_id IS NULL AND a.outcome IS NULL AND NEW.operation='sync' AND NEW.status='claimed' AND NEW.force_password=0 AND NEW.attempt_count=1 AND NEW.claimed_at IS NOT NULL)
 BEGIN SELECT RAISE(IGNORE); END;
-- Do not let an older legacy row reopen for the same unresolved customer,
-- even if the customer's router mapping has changed.
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_fence_reopened_queue
 BEFORE UPDATE ON mikrotik_agent_commands
 WHEN NEW.status IN ('pending','claimed')
 AND NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.command_id=OLD.id)
 AND EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.customer_id=NEW.customer_id AND (a.outcome IS NULL OR a.outcome='write_outcome_unconfirmed'))
 BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_owned_queue_replace
 BEFORE INSERT ON mikrotik_agent_commands
 WHEN EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.command_id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'Oracle-owned queue row requires reconciliation'); END;

-- Durable per-attempt delivery proof, not a second queue. Issuance and
-- authorization must be tied to the exact protected path and host grant.
-- No existing route can issue/authorize a delivery in this draft.
CREATE TABLE IF NOT EXISTS mikrotik_oracle_command_delivery (
 attempt TEXT PRIMARY KEY NOT NULL REFERENCES mikrotik_oracle_command_attempts(attempt) ON DELETE RESTRICT,
 token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
 binding_json TEXT NOT NULL CHECK(length(binding_json)<=4096 AND json_valid(binding_json)),
 issued_at TEXT NOT NULL DEFAULT (datetime('now')),
 authorized_at TEXT
);
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_delivery_insert
 BEFORE INSERT ON mikrotik_oracle_command_delivery
 WHEN NEW.authorized_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM mikrotik_oracle_command_delivery WHERE attempt=NEW.attempt OR token_hash=NEW.token_hash)
 OR NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a
 WHERE a.attempt=NEW.attempt AND a.outcome IS NULL AND a.command_id IS NOT NULL
 AND json_extract(NEW.binding_json,'$.attempt')=a.attempt
 AND json_extract(NEW.binding_json,'$.revision')=a.revision
 AND json_extract(NEW.binding_json,'$.command_id')=a.command_id
 AND json_extract(NEW.binding_json,'$.customer_id')=a.customer_id
 AND json_extract(NEW.binding_json,'$.router_id')=a.router_id
 AND json_extract(NEW.binding_json,'$.telemetry_router_id')=a.telemetry_router_id
 AND json_extract(NEW.binding_json,'$.control_version')=a.control_version
 AND json_extract(NEW.binding_json,'$.desired_state')=a.desired_state
 AND typeof(json_extract(NEW.binding_json,'$.username_hash'))='text'
 AND length(json_extract(NEW.binding_json,'$.username_hash'))=64
 AND json_extract(NEW.binding_json,'$.username_hash') NOT GLOB '*[^0-9a-f]*')
 BEGIN SELECT RAISE(ABORT,'Oracle delivery requires an exact unissued attempt'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_delivery_update
 BEFORE UPDATE ON mikrotik_oracle_command_delivery
 WHEN NEW.attempt IS NOT OLD.attempt OR NEW.token_hash IS NOT OLD.token_hash
 OR NEW.binding_json IS NOT OLD.binding_json OR NEW.issued_at IS NOT OLD.issued_at
 OR OLD.authorized_at IS NOT NULL OR NEW.authorized_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.attempt=OLD.attempt AND a.outcome IS NULL)
 BEGIN SELECT RAISE(ABORT,'Oracle delivery proof is immutable except first authorization'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_delivery_delete
 BEFORE DELETE ON mikrotik_oracle_command_delivery
 BEGIN SELECT RAISE(ABORT,'Oracle delivery proof requires reconciliation'); END;

-- A verified result is never admitted by the journal without a consumed
-- exact-attempt delivery proof. Keep this invariant below the HTTP handler
-- so no alternate internal caller can bypass the prewrite authorization.
-- Late ACK remains valid: compare the permit's original timestamps, not now.
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_verified_receipt_requires_permit
 BEFORE INSERT ON mikrotik_oracle_command_receipts
 WHEN NEW.outcome='verified' AND NOT EXISTS(
 SELECT 1 FROM mikrotik_oracle_command_delivery d
 JOIN mikrotik_oracle_command_attempts a ON a.attempt=d.attempt
 WHERE a.attempt=NEW.attempt AND d.authorized_at IS NOT NULL
 AND datetime(d.issued_at)>=datetime(a.reserved_at)
 AND datetime(d.authorized_at)>=datetime(d.issued_at)
 AND datetime(d.authorized_at)<datetime(d.issued_at,'+2 minutes')
 AND datetime(d.authorized_at)<datetime(a.reserved_at,'+5 minutes')
 AND datetime(d.authorized_at)<=datetime(NEW.recorded_at))
 BEGIN SELECT RAISE(ABORT,'Verified Oracle receipt requires consumed delivery permit'); END;
