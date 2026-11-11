-- Issue #339: additive Huawei/Switch ICMP reachability storage.
-- This migration does not change the existing network_devices management address,
-- MikroTik router scripts, network ping samples, billing, or historical records.
-- It only establishes an explicit device -> telemetry router -> ICMP target mapping.
CREATE TABLE IF NOT EXISTS network_device_icmp_targets (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 device_id INTEGER NOT NULL UNIQUE REFERENCES network_devices(id) ON DELETE CASCADE,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 target_address TEXT NOT NULL CHECK(length(target_address) BETWEEN 7 AND 100),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 created_by INTEGER REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_network_device_icmp_targets_router
 ON network_device_icmp_targets(router_id,enabled);

-- Append-only device-linked observations. No status row is pre-populated:
-- the UI must show Awaiting data until a real authenticated sender is validated.
CREATE TABLE IF NOT EXISTS network_device_icmp_samples (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 target_id INTEGER NOT NULL REFERENCES network_device_icmp_targets(id) ON DELETE CASCADE,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 event_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('online','offline')),
 latency_ms REAL CHECK(latency_ms IS NULL OR latency_ms>=0),
 packet_loss REAL CHECK(packet_loss IS NULL OR (packet_loss>=0 AND packet_loss<=100)),
 source_timestamp TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(router_id,event_id)
);
CREATE INDEX IF NOT EXISTS idx_network_device_icmp_samples_target_time
 ON network_device_icmp_samples(target_id,source_timestamp DESC,id DESC);
