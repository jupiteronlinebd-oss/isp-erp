CREATE TABLE IF NOT EXISTS router_night_schedules (
 router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),zone TEXT NOT NULL,start_min INTEGER NOT NULL CHECK(start_min BETWEEN 0 AND 1439),
 end_min INTEGER NOT NULL CHECK(end_min BETWEEN 0 AND 1439 AND end_min<>start_min),base_profile TEXT NOT NULL,
 boost_profile TEXT NOT NULL CHECK(boost_profile<>base_profile),revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS router_night_members (
 router_id INTEGER NOT NULL REFERENCES router_night_schedules(router_id),customer_id INTEGER NOT NULL REFERENCES customers(id),
 base_profile TEXT NOT NULL,boost_profile TEXT NOT NULL,internal_id TEXT, applied INTEGER NOT NULL DEFAULT 0, retry_ms INTEGER NOT NULL DEFAULT 0, last_error TEXT, PRIMARY KEY(router_id,customer_id)
);
