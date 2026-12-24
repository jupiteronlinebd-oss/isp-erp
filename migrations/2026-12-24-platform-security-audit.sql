CREATE TABLE IF NOT EXISTS platform_security_audit (
 tenant_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('github','cloudflare')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1,
 config_cipher TEXT NOT NULL,
 config_iv TEXT NOT NULL,
 snapshot_cipher TEXT,
 snapshot_iv TEXT,
 baseline_cipher TEXT,
 baseline_iv TEXT,
 last_checked_ms INTEGER NOT NULL DEFAULT 0,
 lease_until_ms INTEGER NOT NULL DEFAULT 0,
 last_alert_ms INTEGER NOT NULL DEFAULT 0,
 last_alert_fingerprint TEXT,
 last_alert_kind TEXT,
 PRIMARY KEY (tenant_id,provider)
);
