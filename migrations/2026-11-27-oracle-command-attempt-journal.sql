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
 desired_state TEXT NOT NULL CHECK(desired_state IN ('on','off')),
 pppoe_username TEXT NOT NULL CHECK(length(pppoe_username) BETWEEN 1 AND 128 AND trim(pppoe_username)=pppoe_username),
 generation TEXT NOT NULL CHECK(length(generation)=64 AND generation NOT GLOB '*[^0-9a-f]*'),
 revision TEXT NOT NULL CHECK(length(revision)=64 AND revision NOT GLOB '*[^0-9a-f]*'),
 test_revision TEXT NOT NULL CHECK(length(test_revision)=64 AND test_revision NOT GLOB '*[^0-9a-f]*'),
 reserved_at TEXT NOT NULL DEFAULT (datetime('now')),
 outcome TEXT CHECK(outcome IN ('verified','rejected_before_write','write_outcome_unconfirmed')),
 outcome_at TEXT,
 CHECK((outcome IS NULL)=(outcome_at IS NULL))
);
-- An uncertain attempt blocks another command even after customer remapping.
CREATE UNIQUE INDEX IF NOT EXISTS idx_mikrotik_oracle_unresolved_customer
 ON mikrotik_oracle_command_attempts(customer_id)
 WHERE outcome IS NULL OR outcome='write_outcome_unconfirmed';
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
 BEFORE UPDATE OF attempt,customer_id,router_id,telemetry_router_id,control_version,actor_staff_id,desired_state,pppoe_username,generation,revision,test_revision,reserved_at
 ON mikrotik_oracle_command_attempts
 BEGIN SELECT RAISE(ABORT,'Oracle attempt binding is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_command_immutable
 BEFORE UPDATE OF command_id ON mikrotik_oracle_command_attempts
 WHEN OLD.command_id IS NOT NULL OR NEW.command_id IS NULL OR NOT EXISTS(
 SELECT 1 FROM mikrotik_agent_commands WHERE id=NEW.command_id AND customer_id=OLD.customer_id AND router_id=OLD.router_id AND status='claimed' AND attempt_count=1)
 BEGIN SELECT RAISE(ABORT,'Oracle queue ownership is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_outcome_immutable
 BEFORE UPDATE OF outcome,outcome_at ON mikrotik_oracle_command_attempts
 WHEN OLD.outcome IS NOT NULL OR NEW.outcome IS NULL OR NEW.outcome_at IS NULL
 BEGIN SELECT RAISE(ABORT,'Oracle terminal outcome is immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_attempt_retain
 BEFORE DELETE ON mikrotik_oracle_command_attempts
 BEGIN SELECT RAISE(ABORT,'Oracle attempt requires explicit reconciliation'); END;

-- Fence legacy queue writers while the Oracle attempt owns the command.
-- The authenticated terminal ACK transition is deliberately not enabled yet.
CREATE TRIGGER IF NOT EXISTS trg_mikrotik_oracle_owned_queue_update
 BEFORE UPDATE ON mikrotik_agent_commands
 WHEN EXISTS(SELECT 1 FROM mikrotik_oracle_command_attempts a WHERE a.command_id=OLD.id)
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
