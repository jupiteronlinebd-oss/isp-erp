-- Separate PPPoE management-agent credential from the working HTTPS telemetry credential.
-- Canonical agent identity is the existing HTTPS/CGNAT telemetry router ID. An API-SSL inventory record is optional.
-- Additive only. Does not touch existing router records, customer invoices, payments or schedulers.
CREATE TABLE IF NOT EXISTS mikrotik_pppoe_agents (
  router_id INTEGER PRIMARY KEY REFERENCES network_ingest_routers(id),
  webhook_name TEXT NOT NULL DEFAULT 'JOS-ERP' CHECK(length(webhook_name) BETWEEN 1 AND 60),
  token_hash TEXT NOT NULL CHECK(length(token_hash)=64),
  created_by_staff_id INTEGER NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  rotated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);
