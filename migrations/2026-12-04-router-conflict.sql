CREATE TABLE IF NOT EXISTS router_conflict_policies (
 router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 mode TEXT NOT NULL CHECK(mode IN('erp','hybrid','router','quarantine')),revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS router_secret_bindings (
 router_id INTEGER NOT NULL REFERENCES router_conflict_policies(router_id), customer_id INTEGER NOT NULL REFERENCES customers(id),
 internal_id TEXT NOT NULL, username TEXT NOT NULL,caller_id TEXT, observed_disabled INTEGER,observed_profile TEXT,
 PRIMARY KEY(router_id,customer_id),UNIQUE(router_id,internal_id)
);
CREATE TABLE IF NOT EXISTS router_sync_conflicts (
 router_id INTEGER NOT NULL REFERENCES router_conflict_policies(router_id),customer_id INTEGER NOT NULL REFERENCES customers(id),
 reason TEXT NOT NULL,first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(router_id,customer_id)
);
