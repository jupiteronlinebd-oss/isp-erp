-- Policy metadata only. Existing log segments, backups and saved numeric retention remain in place.
CREATE TABLE IF NOT EXISTS btrc_local_archive_policy (
 tenant_id TEXT NOT NULL REFERENCES tenant_log_settings(tenant_id),
 scope_key TEXT NOT NULL,
 retention_mode TEXT NOT NULL CHECK(retention_mode IN ('preset','custom','lifetime','inherit','legacy')),
 disk_threshold_percent INTEGER NOT NULL CHECK(disk_threshold_percent BETWEEN 50 AND 95),
 PRIMARY KEY(tenant_id,scope_key)
);
