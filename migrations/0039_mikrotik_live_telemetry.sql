-- Additive MikroTik telemetry and link-state history. Existing tables and records remain untouched.
CREATE TABLE IF NOT EXISTS network_router_telemetry (
  router_id INTEGER PRIMARY KEY REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  identity TEXT,
  board_name TEXT,
  routeros_version TEXT,
  uptime TEXT,
  cpu_load REAL,
  free_memory INTEGER,
  total_memory INTEGER,
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS network_router_ping_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  target_key TEXT NOT NULL CHECK (target_key IN ('google','facebook','youtube','whatsapp','imo','cloudflare','gateway')),
  target_label TEXT NOT NULL,
  target_address TEXT,
  status TEXT NOT NULL CHECK (status IN ('online','offline')),
  latency_ms REAL,
  packet_loss REAL,
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(router_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_router_ping_latest
  ON network_router_ping_samples(router_id,target_key,source_timestamp DESC);
CREATE TABLE IF NOT EXISTS network_router_link_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  interface_name TEXT NOT NULL,
  link_type TEXT NOT NULL CHECK (link_type IN ('interface','wan','gateway','upstream')),
  status TEXT NOT NULL CHECK (status IN ('up','down')),
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(router_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_router_link_events_latest
  ON network_router_link_events(router_id,source_timestamp DESC);
CREATE TABLE IF NOT EXISTS network_router_link_state (
  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
  interface_name TEXT NOT NULL,
  link_type TEXT NOT NULL CHECK (link_type IN ('interface','wan','gateway','upstream')),
  status TEXT NOT NULL CHECK (status IN ('up','down')),
  last_changed_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(router_id,interface_name)
);
