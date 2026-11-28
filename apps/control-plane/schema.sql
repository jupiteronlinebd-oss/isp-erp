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

-- Central payment entitlement policy. Missing grants deny access. No secrets here.
CREATE TABLE IF NOT EXISTS saas_payment_grants (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 grant_key TEXT NOT NULL CHECK(grant_key IN ('gateway.bkash','gateway.bkash_paybill','gateway.nagad','gateway.nagad_paybill','gateway.upay','gateway.sslcommerz','gateway.rocket','gateway.merchant_webhook','feature.configure_credentials','feature.live_mode','feature.auto_settlement_renewal','feature.paybill_webhook','feature.manual_approval')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
 PRIMARY KEY(tenant_id,grant_key)
);
