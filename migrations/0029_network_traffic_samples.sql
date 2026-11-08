-- Store deduplicated RouterOS interface throughput samples.
CREATE TABLE IF NOT EXISTS network_traffic_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  interface_name TEXT NOT NULL,
  rx_bps REAL NOT NULL CHECK (rx_bps >= 0),
  tx_bps REAL NOT NULL CHECK (tx_bps >= 0),
  source_timestamp TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(router_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_traffic_samples_router_time
  ON network_traffic_samples(router_id,source_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_network_traffic_samples_received
  ON network_traffic_samples(received_at DESC);
