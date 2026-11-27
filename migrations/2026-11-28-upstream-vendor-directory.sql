-- Additive directory; existing upstream purchase and IP records are not rewritten.
CREATE TABLE IF NOT EXISTS upstream_directory_presets (
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('category','vendor','bandwidth','threshold')),
  value TEXT NOT NULL,
  updated_by INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
);
CREATE TABLE IF NOT EXISTS upstream_directory_vendors (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  details TEXT NOT NULL,
  logo_key TEXT,
  contract_key TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_by INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (name,category)
);
CREATE TABLE IF NOT EXISTS upstream_directory_vendor_history (
  vendor_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  details TEXT NOT NULL,
  logo_key TEXT,
  contract_key TEXT,
  updated_by INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (vendor_id,revision)
);
CREATE TRIGGER IF NOT EXISTS upstream_directory_preserve_vendor_revision
BEFORE UPDATE ON upstream_directory_vendors
BEGIN
  INSERT INTO upstream_directory_vendor_history
  VALUES (OLD.id,OLD.revision,OLD.name,OLD.category,OLD.details,OLD.logo_key,OLD.contract_key,OLD.updated_by,OLD.updated_at);
END;
CREATE TABLE IF NOT EXISTS upstream_directory_alert_candidates (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_id TEXT NOT NULL,
  graph_id INTEGER NOT NULL,
  condition TEXT NOT NULL CHECK (condition IN ('link_down','high_utilization')),
  observed_at_ms INTEGER NOT NULL,
  detected_at_ms INTEGER NOT NULL,
  resolved_at_ms INTEGER,
  utilization_pct REAL,
  channel_preference TEXT NOT NULL,
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('internal','blocked')),
  delivery_reason TEXT NOT NULL,
  FOREIGN KEY(vendor_id) REFERENCES upstream_directory_vendors(id)
);
CREATE INDEX IF NOT EXISTS upstream_directory_alert_scope ON upstream_directory_alert_candidates(vendor_id,graph_id,condition,resolved_at_ms);
CREATE UNIQUE INDEX IF NOT EXISTS upstream_directory_alert_open ON upstream_directory_alert_candidates(vendor_id,graph_id,condition) WHERE resolved_at_ms IS NULL;
