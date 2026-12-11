-- Typed extensions attach to the existing command queue. Existing sync jobs,
-- credentials, customer state and queue CHECK constraints remain unchanged.
CREATE TABLE IF NOT EXISTS mikrotik_agent_session_observations (
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 username TEXT NOT NULL,
 session_id TEXT NOT NULL,
 incarnation TEXT NOT NULL,
 uptime_seconds INTEGER NOT NULL CHECK(uptime_seconds>=0),
 observed_at_ms INTEGER NOT NULL,
 active INTEGER NOT NULL CHECK(active IN (0,1)),
 PRIMARY KEY(tenant_id,router_id,customer_id)
);
CREATE TABLE IF NOT EXISTS mikrotik_agent_command_metadata (
 command_id INTEGER PRIMARY KEY REFERENCES mikrotik_agent_commands(id),
 tenant_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('caller_id','kick')),
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 username TEXT NOT NULL CHECK(length(username) BETWEEN 1 AND 128),
 control_version INTEGER NOT NULL CHECK(control_version>=0),
 customer_updated_at TEXT,
 profile_snapshot TEXT,
 package_id_snapshot INTEGER,
 caller_id TEXT,
 session_id TEXT,
 session_incarnation TEXT,
 session_uptime_seconds INTEGER CHECK(session_uptime_seconds IS NULL OR session_uptime_seconds BETWEEN 3 AND 315576000),
 requested_by_staff_id INTEGER NOT NULL REFERENCES staff(id),
 authorized_at_ms INTEGER NOT NULL,
 expires_at_ms INTEGER NOT NULL,
 claim_token TEXT,
 claimed_token_hash TEXT,
 outcome TEXT CHECK(outcome IN ('verified','failed','unknown','cancelled') OR outcome IS NULL),
 receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
 UNIQUE(tenant_id,request_id),
 CHECK((kind='caller_id' AND caller_id IS NOT NULL AND session_id IS NULL AND session_incarnation IS NULL AND session_uptime_seconds IS NULL)
    OR (kind='kick' AND caller_id IS NULL AND session_id IS NOT NULL AND session_incarnation IS NOT NULL AND session_uptime_seconds IS NOT NULL))
);
-- A lost receipt must never cause the same observed session to be kicked again.
CREATE UNIQUE INDEX IF NOT EXISTS mikrotik_agent_kick_session_once
 ON mikrotik_agent_command_metadata(tenant_id,router_id,session_id,session_incarnation) WHERE kind='kick';
CREATE INDEX IF NOT EXISTS mikrotik_agent_operation_customer
 ON mikrotik_agent_command_metadata(router_id,customer_id,command_id DESC);
