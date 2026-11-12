-- Desired PPPoE secret state is independent from customer status and observed session state.
CREATE TABLE IF NOT EXISTS mikrotik_secret_intents (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
  desired_enabled INTEGER NOT NULL CHECK(desired_enabled IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1,
  sync_state TEXT NOT NULL DEFAULT 'pending' CHECK(sync_state IN ('pending','applying','applied','failed')),
  router_id INTEGER,
  last_error TEXT,
  requested_by INTEGER,
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  applied_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mikrotik_secret_intents_pending ON mikrotik_secret_intents(sync_state,updated_at);
CREATE TABLE IF NOT EXISTS mikrotik_secret_intent_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  desired_enabled INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  staff_id INTEGER,
  event TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
