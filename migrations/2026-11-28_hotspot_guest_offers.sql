-- Requires the existing Hotspot router policy and canonical billing tables.
-- No data copied, no public enrollment, no passwords or identity documents.
CREATE TABLE IF NOT EXISTS hotspot_guest_offers(
 id INTEGER PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL,
 package_name TEXT NOT NULL CHECK(length(trim(package_name)) BETWEEN 1 AND 100),
 hotspot_profile_name TEXT NOT NULL CHECK(length(trim(hotspot_profile_name)) BETWEEN 1 AND 128),
 duration_minutes INTEGER NOT NULL CHECK(typeof(duration_minutes)='integer' AND duration_minutes BETWEEN 1 AND 525600),
 data_limit_bytes INTEGER CHECK(data_limit_bytes IS NULL OR (typeof(data_limit_bytes)='integer' AND data_limit_bytes BETWEEN 1 AND 9007199254740991)),
 price_minor INTEGER NOT NULL CHECK(typeof(price_minor)='integer' AND price_minor BETWEEN 1 AND 10000000000),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()),
 UNIQUE(tenant_id,id,router_id),
 FOREIGN KEY(tenant_id,router_id) REFERENCES hotspot_router_policies(tenant_id,router_id)
);
CREATE TABLE IF NOT EXISTS hotspot_guest_orders(
 id INTEGER PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 offer_id INTEGER NOT NULL,
 router_id INTEGER NOT NULL,
 customer_id INTEGER NOT NULL,
 invoice_id INTEGER NOT NULL,
 zone_id INTEGER,
 -- Quote is snapshotted server-side; later offer edits cannot change a paid order.
 quoted_price_minor INTEGER NOT NULL CHECK(typeof(quoted_price_minor)='integer' AND quoted_price_minor BETWEEN 1 AND 10000000000),
 quoted_duration_minutes INTEGER NOT NULL CHECK(typeof(quoted_duration_minutes)='integer' AND quoted_duration_minutes BETWEEN 1 AND 525600),
 quoted_limit_bytes INTEGER CHECK(quoted_limit_bytes IS NULL OR (typeof(quoted_limit_bytes)='integer' AND quoted_limit_bytes BETWEEN 1 AND 9007199254740991)),
 quoted_profile_name TEXT NOT NULL CHECK(length(trim(quoted_profile_name)) BETWEEN 1 AND 128),
 payment_id INTEGER,
 status TEXT NOT NULL DEFAULT 'pending_payment'
  CHECK(status IN ('pending_payment','payment_verified','cancelled','active','expired')),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()),
 payment_verified_at INTEGER,
 started_at INTEGER,
 expires_at INTEGER,
 CHECK((started_at IS NULL AND expires_at IS NULL) OR (started_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at>started_at)),
 CHECK(status NOT IN ('active','expired') OR (payment_id IS NOT NULL AND payment_verified_at IS NOT NULL AND started_at IS NOT NULL)),
 CHECK(status<>'payment_verified' OR (payment_id IS NOT NULL AND payment_verified_at IS NOT NULL AND started_at IS NULL)),
 UNIQUE(tenant_id,invoice_id),
 UNIQUE(tenant_id,payment_id),
 FOREIGN KEY(tenant_id,offer_id,router_id) REFERENCES hotspot_guest_offers(tenant_id,id,router_id),
 FOREIGN KEY(tenant_id,router_id,zone_id) REFERENCES hotspot_zones(tenant_id,router_id,id),
 FOREIGN KEY(customer_id) REFERENCES customers(id),
 FOREIGN KEY(invoice_id) REFERENCES invoices(id),
 FOREIGN KEY(payment_id) REFERENCES payments(id)
);
