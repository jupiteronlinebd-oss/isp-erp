-- Additive storage: no existing packet loss samples or billing rows are changed.
CREATE TABLE IF NOT EXISTS network_ping_targets (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 address TEXT NOT NULL COLLATE NOCASE UNIQUE,
 target_key TEXT NOT NULL UNIQUE,
 is_enabled INTEGER NOT NULL DEFAULT 1,
 sync_status TEXT NOT NULL DEFAULT 'pending' CHECK(sync_status IN ('pending','synced','failed')),
 created_by INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_network_ping_targets_sync ON network_ping_targets(sync_status,is_enabled);
ALTER TABLE network_router_ping_samples ADD COLUMN source_ip TEXT;
ALTER TABLE network_router_ping_samples ADD COLUMN destination_ip TEXT;
ALTER TABLE network_router_ping_samples ADD COLUMN wan_interface TEXT;
ALTER TABLE network_router_ping_samples ADD COLUMN gateway_ip TEXT;

-- Custom samples are isolated because the legacy table CHECK allows only seven built-in keys.
-- No rebuild of the legacy telemetry table is necessary.
CREATE TABLE IF NOT EXISTS network_custom_ping_samples (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
 event_id TEXT NOT NULL,
 target_key TEXT NOT NULL REFERENCES network_ping_targets(target_key),
 target_label TEXT NOT NULL,
 target_address TEXT,
 status TEXT NOT NULL CHECK(status IN ('online','offline')),
 latency_ms REAL,
 packet_loss REAL,
 source_timestamp TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT (datetime('now')),
 raw_payload TEXT,
 source_ip TEXT,
 destination_ip TEXT,
 wan_interface TEXT,
 gateway_ip TEXT,
 UNIQUE(router_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_custom_ping_latest ON network_custom_ping_samples(router_id,target_key,source_timestamp DESC);
