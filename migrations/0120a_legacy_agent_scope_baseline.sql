-- Baseline for legacy installations whose router agent and scope fields were provisioned outside SQL migrations.
-- Existing databases should use the project's check-legacy and apply-legacy schema planner.
CREATE TABLE IF NOT EXISTS mikrotik_router_agent_tokens (
  router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT,
  profiles_synced_at TEXT,
  agent_version TEXT,
  last_error TEXT,
  online_since_at TEXT,
  last_latency_ms REAL,
  last_latency_at TEXT,
  pending_token_hash TEXT);

CREATE TABLE IF NOT EXISTS mikrotik_agent_commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  operation TEXT NOT NULL DEFAULT 'sync' CHECK (operation IN ('sync')),
  force_password INTEGER NOT NULL DEFAULT 0 CHECK (force_password IN (0,1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','completed','failed')),
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at TEXT,
  completed_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS mikrotik_webhook_api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS mikrotik_webhook_events (
  event_id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  customer_id INTEGER,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  result TEXT NOT NULL DEFAULT 'queued'
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mikrotik_agent_one_open_command
  ON mikrotik_agent_commands(router_id, customer_id)
  WHERE status IN ('pending','claimed');

CREATE INDEX IF NOT EXISTS idx_mikrotik_agent_command_queue
  ON mikrotik_agent_commands(router_id, status, id);

ALTER TABLE customers ADD COLUMN pppoe_username TEXT;
ALTER TABLE customers ADD COLUMN mac_address TEXT;
ALTER TABLE customers ADD COLUMN branch_id INTEGER REFERENCES branches(id);
ALTER TABLE customers ADD COLUMN pop_id INTEGER REFERENCES pops(id);
ALTER TABLE customers ADD COLUMN mikrotik_router_id INTEGER REFERENCES erp_mikrotik_routers(id) ON DELETE SET NULL;
ALTER TABLE network_devices ADD COLUMN mikrotik_router_id INTEGER REFERENCES erp_mikrotik_routers(id) ON DELETE SET NULL;
ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT NOT NULL DEFAULT 'api_ssl';
ALTER TABLE pops ADD COLUMN archived_at TEXT;
ALTER TABLE branches ADD COLUMN archived_at TEXT;
ALTER TABLE pops ADD COLUMN access_level TEXT NOT NULL DEFAULT 'read' CHECK (access_level IN ('read','write','full'));
ALTER TABLE branches ADD COLUMN access_level TEXT NOT NULL DEFAULT 'read' CHECK (access_level IN ('read','write','full'));
ALTER TABLE staff_branch_scopes ADD COLUMN access_level TEXT NOT NULL DEFAULT 'read' CHECK (access_level IN ('read','write','full'));
