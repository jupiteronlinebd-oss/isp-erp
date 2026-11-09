-- Client-wise PPPoE usage and BTRC-oriented network metadata.
-- Additive schema only. Existing telemetry tables and data are untouched.

CREATE TABLE IF NOT EXISTS network_pppoe_sessions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 customer_id INTEGER REFERENCES customers(id),
 pppoe_username TEXT NOT NULL,
 customer_code TEXT,
 session_id TEXT NOT NULL,
 caller_id TEXT,
 service_name TEXT,
 local_ip TEXT,
 remote_ip TEXT,
 nas_ip TEXT,
 started_at TEXT NOT NULL,
 ended_at TEXT,
 last_seen_at TEXT NOT NULL,
 duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK(duration_seconds >= 0),
 upload_bytes INTEGER NOT NULL DEFAULT 0 CHECK(upload_bytes >= 0),
 download_bytes INTEGER NOT NULL DEFAULT 0 CHECK(download_bytes >= 0),
 terminate_cause TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','closed','unknown')),
 source_event_id TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(router_id, session_id)
);
CREATE INDEX IF NOT EXISTS idx_network_pppoe_sessions_customer_time ON network_pppoe_sessions(customer_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_pppoe_sessions_username_time ON network_pppoe_sessions(pppoe_username, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_pppoe_sessions_remote_ip_time ON network_pppoe_sessions(remote_ip, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_pppoe_sessions_router_status ON network_pppoe_sessions(router_id, status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS network_pppoe_usage_samples (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 customer_id INTEGER REFERENCES customers(id),
 pppoe_username TEXT NOT NULL,
 customer_code TEXT,
 session_id TEXT NOT NULL,
 remote_ip TEXT,
 upload_bytes_total INTEGER NOT NULL CHECK(upload_bytes_total >= 0),
 download_bytes_total INTEGER NOT NULL CHECK(download_bytes_total >= 0),
 upload_bytes_delta INTEGER NOT NULL DEFAULT 0 CHECK(upload_bytes_delta >= 0),
 download_bytes_delta INTEGER NOT NULL DEFAULT 0 CHECK(download_bytes_delta >= 0),
 sampled_at TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT (datetime('now')),
 source_event_id TEXT NOT NULL,
 UNIQUE(router_id, session_id, sampled_at)
);
CREATE INDEX IF NOT EXISTS idx_network_pppoe_usage_samples_customer_time ON network_pppoe_usage_samples(customer_id, sampled_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_pppoe_usage_samples_username_time ON network_pppoe_usage_samples(pppoe_username, sampled_at DESC);

CREATE TABLE IF NOT EXISTS network_flow_records (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 customer_id INTEGER REFERENCES customers(id),
 pppoe_username TEXT,
 customer_code TEXT,
 session_id TEXT,
 source_ip TEXT NOT NULL,
 source_port INTEGER,
 destination_ip TEXT NOT NULL,
 destination_port INTEGER,
 protocol TEXT NOT NULL,
 bytes INTEGER NOT NULL DEFAULT 0 CHECK(bytes >= 0),
 packets INTEGER NOT NULL DEFAULT 0 CHECK(packets >= 0),
 first_seen_at TEXT NOT NULL,
 last_seen_at TEXT NOT NULL,
 translated_source_ip TEXT,
 translated_source_port INTEGER,
 flow_direction TEXT,
 source_event_id TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_network_flow_customer_time ON network_flow_records(customer_id, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_flow_source_ip_time ON network_flow_records(source_ip, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_flow_destination_time ON network_flow_records(destination_ip, destination_port, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_flow_translated_source_time ON network_flow_records(translated_source_ip, translated_source_port, first_seen_at DESC);

CREATE TABLE IF NOT EXISTS network_nat_mappings (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 router_id INTEGER NOT NULL REFERENCES network_ingest_routers(id),
 customer_id INTEGER REFERENCES customers(id),
 pppoe_username TEXT,
 customer_code TEXT,
 session_id TEXT,
 private_ip TEXT NOT NULL,
 private_port INTEGER NOT NULL,
 public_ip TEXT NOT NULL,
 public_port INTEGER NOT NULL,
 destination_ip TEXT,
 destination_port INTEGER,
 protocol TEXT NOT NULL,
 mapping_started_at TEXT NOT NULL,
 mapping_ended_at TEXT,
 source_event_id TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_network_nat_public_tuple_time ON network_nat_mappings(public_ip, public_port, protocol, mapping_started_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_nat_private_tuple_time ON network_nat_mappings(private_ip, private_port, protocol, mapping_started_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_nat_customer_time ON network_nat_mappings(customer_id, mapping_started_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_nat_destination_time ON network_nat_mappings(destination_ip, destination_port, mapping_started_at DESC);
