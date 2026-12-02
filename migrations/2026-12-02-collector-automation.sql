-- Explicit device-export schedules and enrolled-host outage transitions.
-- No schedules, destinations or enabled policies are seeded. ERP restore locks
-- and existing encrypted capture/export tables retain their contracts.
CREATE TABLE IF NOT EXISTS network_config_backup_schedules (
 tenant_id TEXT NOT NULL,family TEXT NOT NULL CHECK(family IN ('mikrotik','device')),device_id INTEGER NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 interval_minutes INTEGER NOT NULL CHECK(interval_minutes BETWEEN 60 AND 10080),
 respect_collection_pause INTEGER NOT NULL DEFAULT 1 CHECK(respect_collection_pause=1),
 requested_by INTEGER NOT NULL REFERENCES staff(id),authorized_ms INTEGER NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1,next_due_ms INTEGER NOT NULL,last_run_id TEXT,
 PRIMARY KEY(tenant_id,family,device_id)
);
CREATE TABLE IF NOT EXISTS network_config_backup_schedule_runs (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,family TEXT NOT NULL,device_id INTEGER NOT NULL,
 schedule_revision INTEGER NOT NULL,due_ms INTEGER NOT NULL,claimed_ms INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('claimed','queued','skipped','failed','review')),
 capture_id TEXT,error_code TEXT,finished_ms INTEGER,
 UNIQUE(tenant_id,family,device_id,schedule_revision,due_ms)
);
CREATE INDEX IF NOT EXISTS network_config_backup_schedule_due ON network_config_backup_schedules(tenant_id,enabled,next_due_ms);
CREATE TABLE IF NOT EXISTS collector_host_alert_settings (
 tenant_id TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 threshold_seconds INTEGER NOT NULL DEFAULT 180 CHECK(threshold_seconds BETWEEN 60 AND 86400),
 rule_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(rule_ids)),
 updated_by INTEGER NOT NULL REFERENCES staff(id),authorized_ms INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS nms_collector_host_open_alert ON nms_alert_events(rule_id,entity_kind,entity_key)
 WHERE entity_kind='collector_host' AND resolved_at IS NULL;
CREATE TABLE IF NOT EXISTS collector_host_alert_deliveries (
 alert_id INTEGER PRIMARY KEY REFERENCES nms_alert_events(id),claimed_ms INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'claimed' CHECK(status IN ('claimed','sent','failed')),
 finished_ms INTEGER
);
