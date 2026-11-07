CREATE TABLE IF NOT EXISTS network_ingest_credentials (
  router_id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL,
  last_seen_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS network_ingest_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('heartbeat','device_status')),
  device_id INTEGER,
  status TEXT,
  latency_ms REAL,
  packet_loss REAL,
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(router_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_ingest_events_received
  ON network_ingest_events(received_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_ingest_events_router
  ON network_ingest_events(router_id, received_at DESC);

CREATE TABLE IF NOT EXISTS network_ingest_device_map (
  router_id INTEGER NOT NULL,
  device_id INTEGER NOT NULL REFERENCES network_devices(id) ON DELETE CASCADE,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (router_id, device_id),
  UNIQUE (device_id)
);
CREATE INDEX IF NOT EXISTS idx_network_ingest_device_map_device
  ON network_ingest_device_map(device_id);
