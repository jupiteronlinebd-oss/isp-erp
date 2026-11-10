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
