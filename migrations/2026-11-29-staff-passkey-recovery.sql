-- Additive, tenant-scoped MFA storage. No plaintext recovery codes or
-- authenticator biometric data are persisted. Existing sessions remain untouched.
CREATE TABLE IF NOT EXISTS staff_passkey_credentials (
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 credential_id TEXT NOT NULL CHECK(length(credential_id) BETWEEN 1 AND 1366),
 origin TEXT NOT NULL CHECK(length(origin) BETWEEN 9 AND 512),
 public_key_x TEXT NOT NULL CHECK(length(public_key_x)=43),
 public_key_y TEXT NOT NULL CHECK(length(public_key_y)=43),
 sign_count INTEGER NOT NULL CHECK(typeof(sign_count)='integer' AND sign_count BETWEEN 0 AND 4294967295),
 enrollment_id TEXT NOT NULL UNIQUE CHECK(length(enrollment_id)=36),
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>0),
 PRIMARY KEY(tenant_id,staff_id),
 UNIQUE(tenant_id,credential_id)
);
CREATE TABLE IF NOT EXISTS staff_passkey_challenges (
 tenant_id TEXT NOT NULL,
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 challenge_hash TEXT NOT NULL CHECK(length(challenge_hash)=64),
 purpose TEXT NOT NULL CHECK(purpose IN ('register','authenticate')),
 origin TEXT NOT NULL CHECK(length(origin) BETWEEN 9 AND 512),
 account_fence TEXT NOT NULL CHECK(length(account_fence)=64),
 session_digest TEXT NOT NULL DEFAULT '' CHECK(length(session_digest) IN (0,64)),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>0),
 consumed_by TEXT,
 PRIMARY KEY(tenant_id,staff_id,challenge_hash)
);
CREATE INDEX IF NOT EXISTS staff_passkey_challenge_expiry ON staff_passkey_challenges(tenant_id,expires_at_ms);
CREATE TABLE IF NOT EXISTS staff_passkey_recovery_codes (
 tenant_id TEXT NOT NULL,
 staff_id INTEGER NOT NULL,
 code_hash TEXT NOT NULL CHECK(length(code_hash)=64 AND code_hash NOT GLOB '*[^0-9a-f]*'),
 ordinal INTEGER NOT NULL CHECK(typeof(ordinal)='integer' AND ordinal BETWEEN 1 AND 8),
 used_at_ms INTEGER CHECK(used_at_ms IS NULL OR (typeof(used_at_ms)='integer' AND used_at_ms>0)),
 PRIMARY KEY(tenant_id,staff_id,code_hash),
 UNIQUE(tenant_id,staff_id,ordinal),
 FOREIGN KEY(tenant_id,staff_id) REFERENCES staff_passkey_credentials(tenant_id,staff_id) ON DELETE RESTRICT
);

-- Account-level requirement survives a missing/changed feature configuration.
-- This is a tracked, one-time additive migration (not a runtime migration).
ALTER TABLE hrm_staff_account_controls ADD COLUMN staff_passkey_required INTEGER NOT NULL DEFAULT 0 CHECK(staff_passkey_required IN (0,1));
