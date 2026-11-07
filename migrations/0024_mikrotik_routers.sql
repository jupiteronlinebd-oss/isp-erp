CREATE TABLE IF NOT EXISTS erp_mikrotik_routers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 8729,
  username TEXT NOT NULL,
  password_ciphertext TEXT NOT NULL,
  protocol_version TEXT NOT NULL DEFAULT 'v3',
  timeout_seconds INTEGER NOT NULL DEFAULT 10,
  routeros_version TEXT,
  board_name TEXT,
  last_test_at TEXT,
  last_test_status TEXT NOT NULL DEFAULT 'not_tested' CHECK (last_test_status IN ('not_tested','connected','failed')),
  last_test_message TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(host, port)
);
CREATE INDEX IF NOT EXISTS idx_erp_mikrotik_routers_active ON erp_mikrotik_routers(is_active, name);
