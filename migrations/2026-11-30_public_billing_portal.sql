CREATE TABLE IF NOT EXISTS billing_portal_preferences (
  tenant_id TEXT PRIMARY KEY,
  redirect_enabled INTEGER NOT NULL DEFAULT 1 CHECK(redirect_enabled IN (0,1)),
  lookup_enabled INTEGER NOT NULL DEFAULT 0 CHECK(lookup_enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS billing_expired_access (
  tenant_id TEXT NOT NULL,router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
  profile_name TEXT NOT NULL,pool_name TEXT NOT NULL,
  radius_enabled INTEGER NOT NULL DEFAULT 0 CHECK(radius_enabled IN (0,1)),
  hotspot_enabled INTEGER NOT NULL DEFAULT 0 CHECK(hotspot_enabled IN (0,1)),
  PRIMARY KEY(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS billing_hosted_links (
  tenant_id TEXT NOT NULL,merchant_id INTEGER NOT NULL REFERENCES payment_merchant_accounts(id),
  hosted_url TEXT NOT NULL,approved_origin TEXT NOT NULL,PRIMARY KEY(tenant_id,merchant_id)
);
CREATE TABLE IF NOT EXISTS billing_lookup_limits (
  tenant_id TEXT NOT NULL,window_id INTEGER NOT NULL,digest TEXT NOT NULL,hits INTEGER NOT NULL,PRIMARY KEY(tenant_id,window_id,digest)
);
CREATE INDEX IF NOT EXISTS idx_billing_lookup_window ON billing_lookup_limits(window_id);
CREATE TABLE IF NOT EXISTS expired_portal_templates (
 tenant_id TEXT NOT NULL, scope TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 branding_enabled INTEGER NOT NULL CHECK(branding_enabled IN (0,1)),
 overrides_enabled INTEGER NOT NULL CHECK(overrides_enabled IN (0,1)),
 identity_json TEXT NOT NULL CHECK(json_valid(identity_json)),
 expired_portal_blocks TEXT NOT NULL CHECK(json_valid(expired_portal_blocks)),
 portal_custom_links TEXT NOT NULL CHECK(json_valid(portal_custom_links)),
 revision INTEGER NOT NULL, published_by INTEGER NOT NULL REFERENCES staff(id),
 PRIMARY KEY(tenant_id,scope)
);
CREATE TABLE IF NOT EXISTS expired_portal_reseller_customers (
 tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id),
 reseller_id INTEGER NOT NULL REFERENCES bw_resellers(id), PRIMARY KEY(tenant_id,customer_id)
);
CREATE TABLE IF NOT EXISTS expired_portal_requests (
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id),
 invoice_id INTEGER NOT NULL REFERENCES invoices(id), kind TEXT NOT NULL, reference TEXT NOT NULL,
 scope TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 state TEXT NOT NULL DEFAULT 'pending', expires_at INTEGER, connection_version INTEGER,
 grantor INTEGER REFERENCES staff(id), amount REAL, UNIQUE(tenant_id,customer_id,invoice_id,kind,reference)
);
CREATE UNIQUE INDEX IF NOT EXISTS expired_portal_trxid ON expired_portal_requests(tenant_id,lower(reference)) WHERE kind='trx';
CREATE UNIQUE INDEX IF NOT EXISTS expired_portal_voucher ON expired_portal_requests(tenant_id,invoice_id) WHERE kind='voucher';
CREATE INDEX IF NOT EXISTS expired_portal_grace_expiry ON expired_portal_requests(kind,state,expires_at);
CREATE TABLE IF NOT EXISTS expired_portal_network (
 tenant_id TEXT PRIMARY KEY,guide_json TEXT NOT NULL CHECK(json_valid(guide_json))
);
