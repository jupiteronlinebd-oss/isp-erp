-- Optional, OFF by default. Apply to a reviewed non-production installation first.
-- Temporary router profiles never alter a billed package, invoice or expiry date.
CREATE TABLE IF NOT EXISTS customer_turbo_boosts (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 customer_id INTEGER NOT NULL REFERENCES customers(id),
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 actor_staff_id INTEGER NOT NULL REFERENCES staff(id),
 authorized_at_ms INTEGER NOT NULL,
 username TEXT NOT NULL,
 package_id INTEGER,
 baseline_profile TEXT NOT NULL,
 boost_profile TEXT NOT NULL,
 control_version INTEGER NOT NULL CHECK(control_version>0),
 expires_at_ms INTEGER NOT NULL,
 request_fingerprint TEXT NOT NULL CHECK(length(request_fingerprint)=64),
 rate_fingerprint TEXT NOT NULL CHECK(length(rate_fingerprint)=64),
 restore_attempts INTEGER NOT NULL DEFAULT 0 CHECK(restore_attempts BETWEEN 0 AND 3),
 restore_last_attempt_ms INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','active','restoring','restored')),
 reason TEXT NOT NULL DEFAULT 'Waiting for verified router acknowledgement',
 boost_command_id INTEGER REFERENCES mikrotik_agent_commands(id),
 restore_command_id INTEGER REFERENCES mikrotik_agent_commands(id),
 checked_at_ms INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(length(username)>0 AND length(baseline_profile)>0 AND length(boost_profile)>0),
 CHECK(boost_profile<>baseline_profile),
 CHECK(expires_at_ms>authorized_at_ms AND expires_at_ms<=authorized_at_ms+86400000)
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_turbo_boost_open
 ON customer_turbo_boosts(tenant_id,customer_id) WHERE status<>'restored';
CREATE INDEX IF NOT EXISTS customer_turbo_boost_due ON customer_turbo_boosts(tenant_id,status,checked_at_ms);
CREATE TRIGGER IF NOT EXISTS customer_turbo_boost_identity_immutable
BEFORE UPDATE OF id,tenant_id,customer_id,router_id,actor_staff_id,authorized_at_ms,username,package_id,baseline_profile,boost_profile,control_version,expires_at_ms,request_fingerprint,rate_fingerprint,created_at ON customer_turbo_boosts
BEGIN SELECT RAISE(ABORT,'Turbo Boost identity and deadline are immutable'); END;
CREATE TRIGGER IF NOT EXISTS customer_turbo_boost_no_delete BEFORE DELETE ON customer_turbo_boosts
BEGIN SELECT RAISE(ABORT,'Retain Turbo Boost history'); END;
CREATE TRIGGER IF NOT EXISTS customer_turbo_boost_state_guard BEFORE UPDATE OF status ON customer_turbo_boosts
WHEN NOT (OLD.status=NEW.status OR (OLD.status='queued' AND NEW.status IN ('active','restoring'))
 OR (OLD.status='active' AND NEW.status='restoring') OR (OLD.status='restoring' AND NEW.status='restored'))
BEGIN SELECT RAISE(ABORT,'Invalid Turbo Boost transition'); END;
