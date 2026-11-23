CREATE TABLE IF NOT EXISTS mikrotik_router_connection_modes (
  router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
  mode_key TEXT NOT NULL CHECK(mode_key IN ('direct_rest','tunnel_rest','outbound_agent')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  priority INTEGER NOT NULL CHECK(priority BETWEEN 1 AND 3),
  endpoint_url TEXT,
  rest_username TEXT,
  rest_ciphertext TEXT,
  health_status TEXT NOT NULL DEFAULT 'not_tested' CHECK(health_status IN ('not_tested','connected','disconnected','unreachable')),
  latency_ms INTEGER,
  last_checked_at TEXT,
  last_seen_at TEXT,
  last_error TEXT,
  is_active_route INTEGER NOT NULL DEFAULT 0 CHECK(is_active_route IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(router_id,mode_key)
);
CREATE INDEX IF NOT EXISTS idx_mikrotik_connection_mode_priority ON mikrotik_router_connection_modes(router_id,enabled,priority);

CREATE TABLE IF NOT EXISTS mikrotik_dispatch_locks (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
