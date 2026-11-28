-- Tenant-scoped extensions. The canonical customers table is near D1's column
-- limit and remains unchanged. No existing package, router, or customer is
-- enrolled automatically. Apply only to an isolated tenant D1 database.
CREATE TABLE IF NOT EXISTS hotspot_package_policies (
  tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 128),
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  allow_free_hotspot INTEGER NOT NULL DEFAULT 0 CHECK(allow_free_hotspot IN (0,1)),
  hotspot_profile_name TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  PRIMARY KEY(tenant_id,package_id),
  CHECK(allow_free_hotspot=0 OR length(trim(coalesce(hotspot_profile_name,''))) BETWEEN 1 AND 128)
);
CREATE TABLE IF NOT EXISTS hotspot_router_policies (
  tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 128),
  router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id) ON DELETE CASCADE,
  allow_local_hotspot INTEGER NOT NULL DEFAULT 0 CHECK(allow_local_hotspot IN (0,1)),
  hotspot_server_name TEXT,
  hotspot_router_identity TEXT,
  expired_pool_name TEXT,
  expired_profile_name TEXT,
  -- Redirect is a stored draft, not a claim that the router was provisioned.
  enable_auto_bill_redirect INTEGER NOT NULL DEFAULT 0 CHECK(enable_auto_bill_redirect IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  PRIMARY KEY(tenant_id,router_id),
  CHECK(allow_local_hotspot=0 OR (length(trim(coalesce(hotspot_server_name,''))) BETWEEN 1 AND 128 AND
    length(trim(coalesce(hotspot_router_identity,''))) BETWEEN 1 AND 128)),
  CHECK(enable_auto_bill_redirect=0 OR (
    length(trim(coalesce(expired_pool_name,''))) BETWEEN 1 AND 128 AND
    length(trim(coalesce(expired_profile_name,''))) BETWEEN 1 AND 128))
);
CREATE TABLE IF NOT EXISTS hotspot_customer_access (
  tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 128),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  hotspot_enabled INTEGER NOT NULL DEFAULT 0 CHECK(hotspot_enabled IN (0,1)),
  hotspot_status TEXT NOT NULL DEFAULT 'disabled' CHECK(hotspot_status IN ('active','expired','disabled')),
  hotspot_username TEXT,
  -- Persist the verified key before device writes so retries cannot adopt an
  -- independently existing account or switch devices after an uncertain write.
  router_id INTEGER,
  managed_server_name TEXT,
  ownership_key TEXT NOT NULL UNIQUE CHECK(length(ownership_key)=36),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  password_fingerprint TEXT,
  checked_at INTEGER,
  next_check_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_expire_date TEXT,
  error_code TEXT,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(tenant_id,customer_id),
  CHECK((router_id IS NULL AND hotspot_username IS NULL AND managed_server_name IS NULL) OR
        (router_id IS NOT NULL AND hotspot_username IS NOT NULL AND managed_server_name IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS hotspot_bound_account_idx
ON hotspot_customer_access(tenant_id,router_id,hotspot_username COLLATE NOCASE) WHERE router_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS hotspot_access_due_idx
ON hotspot_customer_access(tenant_id,next_check_at,customer_id);
CREATE TABLE IF NOT EXISTS hotspot_settlement_reconcile (
  tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 128),
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  customer_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(tenant_id,payment_id),
  FOREIGN KEY(tenant_id,customer_id) REFERENCES hotspot_customer_access(tenant_id,customer_id)
);
