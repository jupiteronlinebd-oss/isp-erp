CREATE TABLE IF NOT EXISTS router_maintenance_policies (
 router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),
 tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 paused INTEGER NOT NULL CHECK(paused IN(0,1)), revision INTEGER NOT NULL DEFAULT 1
);
