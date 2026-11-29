
-- One-time installation state for an explicitly provisioned isolated ERP DB.
-- Signed license is not an administrator password or a support credential.
-- No existing business data, authentication, or deployment binding is changed.
CREATE TABLE IF NOT EXISTS tenant_installation_state (
 tenant_id TEXT PRIMARY KEY NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 claim_id TEXT NOT NULL UNIQUE CHECK(length(claim_id)=36),
 signed_license TEXT NOT NULL CHECK(length(signed_license) BETWEEN 1 AND 24000),
 completed_at_ms INTEGER NOT NULL CHECK(typeof(completed_at_ms)='integer' AND completed_at_ms>0)
);
