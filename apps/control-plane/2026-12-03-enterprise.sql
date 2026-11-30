CREATE TABLE IF NOT EXISTS saas_enterprise_controls (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id),
 control_key TEXT NOT NULL, policy TEXT NOT NULL CHECK(policy IN('allow','default_on','default_off','locked')),
 revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, PRIMARY KEY(tenant_id,control_key)
);
CREATE TABLE IF NOT EXISTS saas_installation_guard (
 tenant_id TEXT PRIMARY KEY REFERENCES saas_tenants(tenant_id),
 public_key TEXT CHECK(public_key IS NULL OR length(public_key)=43),
 blocked INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN(0,1)),
 last_signed_ms INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1
);
