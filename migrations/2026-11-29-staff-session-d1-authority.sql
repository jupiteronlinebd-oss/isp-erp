-- Additive session authority for an explicitly enabled installation only.
-- Existing KV sessions, staff accounts, payments and business data are untouched.
CREATE TABLE IF NOT EXISTS staff_auth_session_records (
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 session_digest TEXT NOT NULL CHECK(length(session_digest)=64 AND session_digest NOT GLOB '*[^0-9a-f]*'),
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>0),
 last_activity_at_ms INTEGER NOT NULL CHECK(typeof(last_activity_at_ms)='integer' AND last_activity_at_ms>=created_at_ms),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>last_activity_at_ms),
 geo_enforced INTEGER NOT NULL CHECK(geo_enforced IN (0,1)),
 remember_me INTEGER NOT NULL CHECK(remember_me IN (0,1)),
 revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR (typeof(revoked_at_ms)='integer' AND revoked_at_ms>=created_at_ms)),
 PRIMARY KEY(tenant_id,session_digest)
);
CREATE INDEX IF NOT EXISTS staff_auth_session_account_idx ON staff_auth_session_records(tenant_id,staff_id,expires_at_ms);


-- Hashed login throttle buckets for the opt-in D1 authority mode. One row per
-- tenant + bucket, bounded counters and expiry; no raw IP, email or passwords.
CREATE TABLE IF NOT EXISTS staff_auth_login_limits (
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 64),
 bucket_key TEXT NOT NULL CHECK(length(bucket_key) BETWEEN 65 AND 96),
 attempts INTEGER NOT NULL CHECK(typeof(attempts)='integer' AND attempts BETWEEN 1 AND 41),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>0),
 PRIMARY KEY(tenant_id,bucket_key)
);
CREATE INDEX IF NOT EXISTS staff_auth_login_limits_expiry_idx ON staff_auth_login_limits(tenant_id,expires_at_ms);
