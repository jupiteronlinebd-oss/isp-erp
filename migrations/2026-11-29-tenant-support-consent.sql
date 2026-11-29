
-- Opt-in temporary read-only diagnostics consent, not a remote admin session.
CREATE TABLE IF NOT EXISTS tenant_support_grants (
 tenant_id TEXT NOT NULL REFERENCES tenant_installation_state(tenant_id) ON DELETE RESTRICT,
 grant_id TEXT NOT NULL CHECK(length(grant_id)=36),
 token_digest TEXT NOT NULL UNIQUE CHECK(length(token_digest)=64 AND token_digest NOT GLOB '*[^a-f0-9]*'),
 license_digest TEXT NOT NULL CHECK(length(license_digest)=64 AND license_digest NOT GLOB '*[^a-f0-9]*'),
 scope TEXT NOT NULL CHECK(scope='installation.readiness'),
 issued_by INTEGER NOT NULL REFERENCES staff(id),
 issued_at_ms INTEGER NOT NULL,
 expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>issued_at_ms AND expires_at_ms-issued_at_ms<=7200000),
 revoked_at_ms INTEGER,
 last_read_at_ms INTEGER,
 change_id TEXT NOT NULL UNIQUE CHECK(length(change_id)=36),
 PRIMARY KEY(tenant_id,grant_id)
);
CREATE INDEX IF NOT EXISTS idx_tenant_support_grants_active ON tenant_support_grants(tenant_id,expires_at_ms,revoked_at_ms);
