-- Per-router sliding-window request counter for authenticated telemetry ingestion.
-- The Worker enforces a maximum of 120 accepted requests per router per 60-second window.
CREATE TABLE IF NOT EXISTS network_ingest_rate_limits (
  router_id INTEGER PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0
);
