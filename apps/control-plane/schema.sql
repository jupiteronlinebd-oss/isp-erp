-- Apply ONLY to a newly provisioned, isolated platform control-plane database.
-- This is intentionally outside the ERP migrations directory.
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS saas_tenants (
  tenant_id TEXT PRIMARY KEY NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 63 AND tenant_id NOT GLOB '*[^a-z0-9-]*' AND substr(tenant_id,1,1) <> '-' AND substr(tenant_id,-1,1) <> '-'),
  display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 120),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','active','suspended')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS saas_domains (
  hostname TEXT PRIMARY KEY NOT NULL CHECK(length(hostname) BETWEEN 3 AND 253 AND hostname=lower(hostname) AND hostname NOT GLOB '*[^a-z0-9.-]*' AND instr(hostname,'.')>0 AND substr(hostname,-1,1)<>'.'),
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  verified_at_ms INTEGER CHECK(verified_at_ms IS NULL OR (typeof(verified_at_ms)='integer' AND verified_at_ms>0))
);
-- No secrets or customer data in this registry. References are not credentials.
CREATE TABLE IF NOT EXISTS saas_resource_assignments (
  kind TEXT NOT NULL CHECK(kind IN ('worker','d1','kv','r2','credential_scope','android_app')),
  resource_id TEXT NOT NULL CHECK(length(resource_id) BETWEEN 1 AND 200 AND resource_id=trim(resource_id) AND resource_id=lower(resource_id) AND resource_id NOT GLOB '*[^a-z0-9._-]*'),
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  PRIMARY KEY(kind,resource_id)
);
CREATE TABLE IF NOT EXISTS saas_licenses (
  tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  term TEXT NOT NULL CHECK(term IN ('trial','monthly','yearly','lifetime','custom')),
  starts_at_ms INTEGER NOT NULL CHECK(typeof(starts_at_ms)='integer' AND starts_at_ms>=0 AND starts_at_ms<=9007199254740991),
  expires_at_ms INTEGER CHECK(expires_at_ms IS NULL OR (typeof(expires_at_ms)='integer' AND expires_at_ms>starts_at_ms AND expires_at_ms<=9007199254740991)),
  CHECK((term='lifetime' AND expires_at_ms IS NULL) OR (term<>'lifetime' AND expires_at_ms IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS saas_module_catalog (
  module_key TEXT PRIMARY KEY NOT NULL
);
INSERT OR IGNORE INTO saas_module_catalog(module_key) VALUES
 ('dashboard'),('clients'),('billing'),('payments'),('mikrotik'),('pppoe_monitoring'),
 ('olt_onu'),('switch_monitoring'),('btrc_logs'),('collector'),('hrm'),('accounting'),
 ('branches'),('customer_portal'),('mobile'),('notifications'),('ai_support'),
 ('backup_restore'),('branding'),('white_label_app'),('inventory'),('support'),('reseller');
CREATE TABLE IF NOT EXISTS saas_module_grants (
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  module_key TEXT NOT NULL REFERENCES saas_module_catalog(module_key) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
  PRIMARY KEY(tenant_id,module_key)
);
CREATE TABLE IF NOT EXISTS saas_limits (
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  resource_key TEXT NOT NULL CHECK(resource_key IN ('clients','staff','routers','olts','switches')),
  max_count INTEGER CHECK(max_count IS NULL OR (typeof(max_count)='integer' AND max_count>=0 AND max_count<=9007199254740991)),
  PRIMARY KEY(tenant_id,resource_key)
);
CREATE TABLE IF NOT EXISTS saas_control_audit (
  audit_id INTEGER PRIMARY KEY,
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK(length(trim(action)) BETWEEN 1 AND 100),
  request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id)) BETWEEN 1 AND 128),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS saas_audit_no_update BEFORE UPDATE ON saas_control_audit BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_audit_no_delete BEFORE DELETE ON saas_control_audit BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
CREATE INDEX IF NOT EXISTS saas_domain_tenant_idx ON saas_domains(tenant_id);
CREATE INDEX IF NOT EXISTS saas_resource_tenant_idx ON saas_resource_assignments(tenant_id);
CREATE INDEX IF NOT EXISTS saas_audit_tenant_idx ON saas_control_audit(tenant_id,audit_id);

-- Versioned, append-only snapshots of draft settings. Never activates a tenant.
CREATE TABLE IF NOT EXISTS saas_pending_config_revisions (
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND length(snapshot_json)<=16384),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,revision)
);
CREATE TRIGGER IF NOT EXISTS saas_pending_config_no_update BEFORE UPDATE ON saas_pending_config_revisions BEGIN
 SELECT RAISE(ABORT,'configuration revisions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_pending_config_no_delete BEFORE DELETE ON saas_pending_config_revisions BEGIN
 SELECT RAISE(ABORT,'configuration revisions are immutable');
END;

-- Independent central release registry. Never apply to an ERP business database.
-- A catalog admission is an immutable audit of signature verification, not deployment approval.
CREATE TABLE IF NOT EXISTS saas_release_catalog_admissions (
 sequence INTEGER NOT NULL UNIQUE CHECK(typeof(sequence)='integer' AND sequence BETWEEN 1 AND 9007199254740991),
 digest TEXT PRIMARY KEY NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^a-f0-9]*'),
 issued_at INTEGER NOT NULL CHECK(typeof(issued_at)='integer' AND issued_at>=0),
 expires_at INTEGER NOT NULL CHECK(typeof(expires_at)='integer' AND expires_at>issued_at AND expires_at-issued_at<=604800),
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json)<=262144),
 signature_hex TEXT NOT NULL CHECK(length(signature_hex)=128 AND signature_hex NOT GLOB '*[^a-f0-9]*'),
 key_fingerprint TEXT NOT NULL CHECK(length(key_fingerprint)=64 AND key_fingerprint NOT GLOB '*[^a-f0-9]*'),
 actor_subject TEXT NOT NULL CHECK(length(actor_subject) BETWEEN 1 AND 256),
 admitted_at INTEGER NOT NULL CHECK(typeof(admitted_at)='integer' AND admitted_at>=issued_at AND admitted_at<expires_at)
);
CREATE TABLE IF NOT EXISTS saas_release_artifact_registry (
 version TEXT PRIMARY KEY NOT NULL CHECK(length(version) BETWEEN 1 AND 64),
 source_sha TEXT NOT NULL CHECK(length(source_sha)=40 AND source_sha NOT GLOB '*[^a-f0-9]*'),
 artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^a-f0-9]*'),
 schema_min INTEGER NOT NULL CHECK(typeof(schema_min)='integer' AND schema_min>=0),
 schema_max INTEGER NOT NULL CHECK(typeof(schema_max)='integer' AND schema_max>=schema_min),
 first_sequence INTEGER NOT NULL REFERENCES saas_release_catalog_admissions(sequence) ON DELETE RESTRICT
);
CREATE TRIGGER IF NOT EXISTS saas_catalog_no_update BEFORE UPDATE ON saas_release_catalog_admissions BEGIN
 SELECT RAISE(ABORT,'catalog admissions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_catalog_no_delete BEFORE DELETE ON saas_release_catalog_admissions BEGIN
 SELECT RAISE(ABORT,'catalog admissions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_release_artifact_no_update BEFORE UPDATE ON saas_release_artifact_registry BEGIN
 SELECT RAISE(ABORT,'release artifacts are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_release_artifact_no_delete BEFORE DELETE ON saas_release_artifact_registry BEGIN
 SELECT RAISE(ABORT,'release artifacts are immutable');
END;

-- Global desired automatic-release policy. This is NOT a provider execution
-- permission. No tenant business database is touched by this control schema.
CREATE TABLE IF NOT EXISTS saas_release_policy_revisions (
 revision INTEGER PRIMARY KEY NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
 auto_update INTEGER NOT NULL CHECK(typeof(auto_update)='integer' AND auto_update IN (0,1)),
 auto_rollback INTEGER NOT NULL CHECK(typeof(auto_rollback)='integer' AND auto_rollback IN (0,1)),
 channel TEXT NOT NULL CHECK(channel='stable'),
 actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO saas_release_policy_revisions(revision,auto_update,auto_rollback,channel,actor_subject)
 VALUES(1,1,1,'stable','initial-owner-approved-default');
CREATE TRIGGER IF NOT EXISTS saas_release_policy_no_update BEFORE UPDATE ON saas_release_policy_revisions BEGIN
 SELECT RAISE(ABORT,'release policy revisions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_release_policy_no_delete BEFORE DELETE ON saas_release_policy_revisions BEGIN
 SELECT RAISE(ABORT,'release policy revisions are immutable');
END;

-- Exact-artifact feature review decisions; not deployment permission.
CREATE TABLE IF NOT EXISTS saas_feature_preview_reviews (
 catalog_digest TEXT NOT NULL REFERENCES saas_release_catalog_admissions(digest) ON DELETE RESTRICT,
 version TEXT NOT NULL REFERENCES saas_release_artifact_registry(version) ON DELETE RESTRICT,
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
 receipt_digest TEXT NOT NULL CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB '*[^a-f0-9]*'),
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json) AND length(receipt_json)<=16384),
 signature_hex TEXT NOT NULL CHECK(length(signature_hex)=128 AND signature_hex NOT GLOB '*[^a-f0-9]*'),
 decision TEXT NOT NULL CHECK(decision IN ('approved','rejected')),
 actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
 reviewed_at INTEGER NOT NULL CHECK(typeof(reviewed_at)='integer' AND reviewed_at>=0),
 PRIMARY KEY(catalog_digest,version,revision)
);
CREATE TRIGGER IF NOT EXISTS saas_feature_preview_no_update BEFORE UPDATE ON saas_feature_preview_reviews BEGIN
 SELECT RAISE(ABORT,'preview decisions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_feature_preview_no_delete BEFORE DELETE ON saas_feature_preview_reviews BEGIN
 SELECT RAISE(ABORT,'preview decisions are immutable');
END;


-- Stage-only rehearsal journal in CONTROL_DB. Reservation and result are
-- append-only; uncertain/missing results keep the tenant locked. No live worker
-- or ERP business DB is accessed by this schema.
CREATE TABLE IF NOT EXISTS saas_stage_release_attempts (
 attempt_id TEXT PRIMARY KEY NOT NULL CHECK(length(attempt_id)=36),
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 worker_name TEXT NOT NULL CHECK(worker_name LIKE 'stage-%' AND length(worker_name)<=63),
 operation TEXT NOT NULL CHECK(operation IN ('update','rollback')),
 expected_deployment_id TEXT NOT NULL CHECK(length(expected_deployment_id)=36),
 target_worker_version_id TEXT NOT NULL CHECK(length(target_worker_version_id)=36),
 target_version TEXT NOT NULL REFERENCES saas_release_artifact_registry(version) ON DELETE RESTRICT,
 artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^a-f0-9]*'),
 binding_fingerprint TEXT NOT NULL CHECK(length(binding_fingerprint)=64 AND binding_fingerprint NOT GLOB '*[^a-f0-9]*'),
 catalog_digest TEXT NOT NULL REFERENCES saas_release_catalog_admissions(digest) ON DELETE RESTRICT,
 policy_revision INTEGER NOT NULL REFERENCES saas_release_policy_revisions(revision) ON DELETE RESTRICT,
 preview_revision INTEGER NOT NULL CHECK(typeof(preview_revision)='integer' AND preview_revision>=0),
 preview_digest TEXT CHECK(preview_digest IS NULL OR (length(preview_digest)=64 AND preview_digest NOT GLOB '*[^a-f0-9]*')),
 actor_subject TEXT NOT NULL CHECK(length(actor_subject) BETWEEN 1 AND 256),
 created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer' AND created_at>=0),
 CHECK((operation='rollback' AND preview_revision=0 AND preview_digest IS NULL) OR (operation='update' AND preview_revision>0 AND preview_digest IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS saas_stage_release_attempt_results (
 attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_stage_release_attempts(attempt_id) ON DELETE RESTRICT,
 outcome TEXT NOT NULL CHECK(outcome IN ('verified','cancelled','uncertain')),
 observed_deployment_id TEXT CHECK(observed_deployment_id IS NULL OR length(observed_deployment_id)=36),
 recorded_at INTEGER NOT NULL CHECK(typeof(recorded_at)='integer' AND recorded_at>=0),
 CHECK(outcome<>'verified' OR observed_deployment_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS saas_stage_attempt_tenant_idx ON saas_stage_release_attempts(tenant_id);
CREATE TRIGGER IF NOT EXISTS saas_stage_attempt_no_update BEFORE UPDATE ON saas_stage_release_attempts BEGIN
 SELECT RAISE(ABORT,'stage attempts are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_stage_attempt_no_delete BEFORE DELETE ON saas_stage_release_attempts BEGIN
 SELECT RAISE(ABORT,'stage attempts are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_stage_attempt_result_no_update BEFORE UPDATE ON saas_stage_release_attempt_results BEGIN
 SELECT RAISE(ABORT,'stage attempt results are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_stage_attempt_result_no_delete BEFORE DELETE ON saas_stage_release_attempt_results BEGIN
 SELECT RAISE(ABORT,'stage attempt results are immutable');
END;


-- A confirmed synthetic failure can reserve exactly one rollback child under
-- the original update lock. Both attempts and results remain immutable.
CREATE TABLE IF NOT EXISTS saas_stage_release_recovery_links (
 parent_attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_stage_release_attempts(attempt_id) ON DELETE RESTRICT,
 child_attempt_id TEXT NOT NULL UNIQUE REFERENCES saas_stage_release_attempts(attempt_id) ON DELETE RESTRICT,
 CHECK(parent_attempt_id<>child_attempt_id)
);
CREATE TRIGGER IF NOT EXISTS saas_stage_recovery_link_validate BEFORE INSERT ON saas_stage_release_recovery_links BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM saas_stage_release_attempts p JOIN saas_stage_release_attempts c
  ON p.tenant_id=c.tenant_id AND p.worker_name=c.worker_name AND p.binding_fingerprint=c.binding_fingerprint
  AND p.catalog_digest=c.catalog_digest AND p.policy_revision=c.policy_revision
  WHERE p.attempt_id=NEW.parent_attempt_id AND c.attempt_id=NEW.child_attempt_id
  AND p.operation='update' AND c.operation='rollback'
  AND p.target_worker_version_id<>c.target_worker_version_id
  AND NOT EXISTS(SELECT 1 FROM saas_stage_release_attempt_results WHERE attempt_id IN (p.attempt_id,c.attempt_id))
 ) THEN RAISE(ABORT,'invalid stage recovery link') END;
END;
CREATE TRIGGER IF NOT EXISTS saas_stage_recovery_link_no_update BEFORE UPDATE ON saas_stage_release_recovery_links BEGIN
 SELECT RAISE(ABORT,'stage recovery links are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_stage_recovery_link_no_delete BEFORE DELETE ON saas_stage_release_recovery_links BEGIN
 SELECT RAISE(ABORT,'stage recovery links are immutable');
END;

-- Immutable one-time provider dispatch claim for the existing reserved attempt.
CREATE TABLE IF NOT EXISTS saas_stage_provider_dispatches (
 attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_stage_release_attempts(attempt_id) ON DELETE RESTRICT,
 permit_digest TEXT NOT NULL CHECK(length(permit_digest)=64 AND permit_digest NOT GLOB '*[^a-f0-9]*'),
 claimed_at INTEGER NOT NULL CHECK(typeof(claimed_at)='integer' AND claimed_at>=0)
);
CREATE TRIGGER IF NOT EXISTS saas_stage_provider_dispatch_no_update BEFORE UPDATE ON saas_stage_provider_dispatches BEGIN
 SELECT RAISE(ABORT,'stage provider dispatches are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_stage_provider_dispatch_no_delete BEFORE DELETE ON saas_stage_provider_dispatches BEGIN
 SELECT RAISE(ABORT,'stage provider dispatches are immutable');
END;

-- Demo setup metadata only; never grants live ERP access or allocates storage.
CREATE TABLE IF NOT EXISTS saas_demo_revisions (
 demo_id TEXT NOT NULL CHECK(length(demo_id)=36),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),
 action TEXT NOT NULL CHECK(action IN ('generate','extend','revoke')),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>0),
 recorded_at_ms INTEGER NOT NULL CHECK(typeof(recorded_at_ms)='integer' AND recorded_at_ms>=0),
 actor_subject TEXT NOT NULL CHECK(length(actor_subject) BETWEEN 1 AND 256),
 PRIMARY KEY(demo_id,revision),
 CHECK(expires_at_ms>recorded_at_ms)
);
CREATE TRIGGER IF NOT EXISTS saas_demo_revision_validate BEFORE INSERT ON saas_demo_revisions BEGIN
 SELECT CASE WHEN NEW.action='generate' AND (NEW.revision<>1 OR EXISTS(SELECT 1 FROM saas_demo_revisions WHERE demo_id=NEW.demo_id))
 THEN RAISE(ABORT,'invalid demo generation') END;
 SELECT CASE WHEN NEW.action<>'generate' AND NOT EXISTS(
 SELECT 1 FROM saas_demo_revisions p WHERE p.demo_id=NEW.demo_id
 AND p.revision=NEW.revision-1 AND p.action<>'revoke' AND p.expires_at_ms>NEW.recorded_at_ms
 AND p.recorded_at_ms<=NEW.recorded_at_ms
 AND NOT EXISTS(SELECT 1 FROM saas_demo_revisions n WHERE n.demo_id=p.demo_id AND n.revision>p.revision)
 AND ((NEW.action='extend' AND NEW.expires_at_ms>p.expires_at_ms) OR (NEW.action='revoke' AND NEW.expires_at_ms=p.expires_at_ms))
 ) THEN RAISE(ABORT,'stale or invalid demo transition') END;
END;
CREATE TRIGGER IF NOT EXISTS saas_demo_revision_no_update BEFORE UPDATE ON saas_demo_revisions BEGIN
 SELECT RAISE(ABORT,'demo revisions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_demo_revision_no_delete BEFORE DELETE ON saas_demo_revisions BEGIN
 SELECT RAISE(ABORT,'demo revisions are immutable');
END;
