CREATE TABLE IF NOT EXISTS network_accounting_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 event_id TEXT NOT NULL,
 event_type TEXT NOT NULL CHECK(event_type IN ('pppoe_session','pppoe_usage_sample','flow_batch','nat_mapping_batch','dns_activity_batch')),
 source_timestamp TEXT NOT NULL,
 record_count INTEGER NOT NULL DEFAULT 1 CHECK(record_count BETWEEN 1 AND 100),
 received_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(router_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_accounting_events_received ON network_accounting_events(received_at DESC);

CREATE TABLE IF NOT EXISTS network_accounting_ingest_rate_limits (
 router_id INTEGER PRIMARY KEY REFERENCES network_ingest_routers(id),
 window_started_at INTEGER NOT NULL,
 request_count INTEGER NOT NULL DEFAULT 0
);
