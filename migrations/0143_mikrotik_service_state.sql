-- Persist desired and observed MikroTik service state used by the Router Agent.
-- Additive and idempotent: existing customers, invoices, payments and router
-- records are never rewritten by this migration.
CREATE TABLE IF NOT EXISTS customer_mikrotik_service_desired (
 customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
 desired_enabled INTEGER NOT NULL DEFAULT 1 CHECK (desired_enabled IN (0,1)),
 target_router_id INTEGER,
 requested_by_staff_id INTEGER,
 requested_at TEXT NOT NULL DEFAULT (datetime('now')),
 sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','failed','synced')),
 last_attempt_at TEXT,
 last_synced_at TEXT,
 last_router_reachable INTEGER CHECK (last_router_reachable IN (0,1) OR last_router_reachable IS NULL),
 last_error TEXT,
 manual_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_override IN (0,1))
);
CREATE INDEX IF NOT EXISTS idx_customer_mikrotik_service_desired_router_queue
 ON customer_mikrotik_service_desired(target_router_id,sync_status,requested_at);

CREATE TABLE IF NOT EXISTS customer_mikrotik_service_state (
 customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
 router_id INTEGER,
 pppoe_username TEXT NOT NULL,
 service_enabled INTEGER NOT NULL CHECK (service_enabled IN (0,1)),
 updated_by_staff_id INTEGER,
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_mikrotik_service_state_router
 ON customer_mikrotik_service_state(router_id,service_enabled,updated_at);

CREATE TABLE IF NOT EXISTS customer_mikrotik_agent_state (
 customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
 router_id INTEGER,
 profile_name TEXT,
 service_enabled INTEGER NOT NULL CHECK (service_enabled IN (0,1)),
 connection_status TEXT NOT NULL CHECK (connection_status IN ('online','offline','unknown')),
 last_checked_at TEXT NOT NULL,
 last_command_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_customer_mikrotik_agent_state_router_checked
 ON customer_mikrotik_agent_state(router_id,last_checked_at);
