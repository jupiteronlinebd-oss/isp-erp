-- Per-router BTRC collection controls. All collection is disabled by default.
CREATE TABLE IF NOT EXISTS btrc_accounting_router_settings (
 router_id INTEGER PRIMARY KEY REFERENCES network_ingest_routers(id) ON DELETE CASCADE,
 accounting_enabled INTEGER NOT NULL DEFAULT 0 CHECK(accounting_enabled IN (0,1)),
 session_enabled INTEGER NOT NULL DEFAULT 1 CHECK(session_enabled IN (0,1)),
 usage_enabled INTEGER NOT NULL DEFAULT 1 CHECK(usage_enabled IN (0,1)),
 flow_enabled INTEGER NOT NULL DEFAULT 0 CHECK(flow_enabled IN (0,1)),
 nat_enabled INTEGER NOT NULL DEFAULT 0 CHECK(nat_enabled IN (0,1)),
 sampling_interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK(sampling_interval_seconds BETWEEN 30 AND 3600),
 retention_days INTEGER NOT NULL DEFAULT 365 CHECK(retention_days BETWEEN 30 AND 3650),
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_by INTEGER
);
