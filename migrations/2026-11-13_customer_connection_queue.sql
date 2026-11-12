-- Additive desired-state queue, independent of customer.status and all billing records.
-- Migration must be applied before enabling API routes. No existing rows are changed.
CREATE TABLE IF NOT EXISTS customer_connection_control (
 customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
 desired_state TEXT NOT NULL CHECK (desired_state IN ('on','off')),
 sync_state TEXT NOT NULL DEFAULT 'pending' CHECK (sync_state IN ('pending','failed','synced')),
 version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
 requested_pppoe_username TEXT,
 requested_by_staff_id INTEGER,
 requested_at TEXT NOT NULL DEFAULT (datetime('now')),
 last_attempt_at TEXT,
 last_attempt_router_id INTEGER,
 last_synced_at TEXT,
 last_synced_state TEXT CHECK (last_synced_state IN ('on','off')),
 last_error TEXT,
 next_retry_at TEXT,
 retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0)
);
CREATE INDEX IF NOT EXISTS idx_customer_connection_control_queue
 ON customer_connection_control(sync_state,next_retry_at,requested_at);
CREATE TABLE IF NOT EXISTS customer_connection_control_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 version INTEGER NOT NULL,
 actor_staff_id INTEGER,
 router_id INTEGER,
 previous_desired_state TEXT,
 desired_state TEXT NOT NULL CHECK (desired_state IN ('on','off')),
 action TEXT NOT NULL CHECK (action IN ('requested','synced','failed')),
 detail TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_connection_audit_customer
 ON customer_connection_control_audit(customer_id,created_at);

-- Write the actor/version/history atomically with successful desired-state mutations.
CREATE TRIGGER IF NOT EXISTS trg_customer_connection_request_insert
 AFTER INSERT ON customer_connection_control
 BEGIN
 INSERT INTO customer_connection_control_audit(customer_id,version,actor_staff_id,previous_desired_state,desired_state,action)
 VALUES(NEW.customer_id,NEW.version,NEW.requested_by_staff_id,NULL,NEW.desired_state,'requested');
 END;
CREATE TRIGGER IF NOT EXISTS trg_customer_connection_request_update
 AFTER UPDATE OF version ON customer_connection_control
 WHEN NEW.version>OLD.version
 BEGIN
 INSERT INTO customer_connection_control_audit(customer_id,version,actor_staff_id,previous_desired_state,desired_state,action)
 VALUES(NEW.customer_id,NEW.version,NEW.requested_by_staff_id,OLD.desired_state,NEW.desired_state,'requested');
 END;

-- Only an actual successful compare-and-swap retry/ACK writes a sync audit row.
CREATE TRIGGER IF NOT EXISTS trg_customer_connection_ack_update
 AFTER UPDATE OF sync_state,retry_count ON customer_connection_control
 WHEN NEW.version=OLD.version
   AND (NEW.sync_state<>OLD.sync_state OR NEW.retry_count<>OLD.retry_count)
 BEGIN
 INSERT INTO customer_connection_control_audit(customer_id,version,router_id,desired_state,action,detail)
 VALUES(NEW.customer_id,NEW.version,NEW.last_attempt_router_id,NEW.desired_state,
  CASE WHEN NEW.sync_state='synced' THEN 'synced' ELSE 'failed' END,NEW.last_error);
 END;
