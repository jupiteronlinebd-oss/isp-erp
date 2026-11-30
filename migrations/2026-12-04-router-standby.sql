CREATE TABLE IF NOT EXISTS router_standby_policies (
 tenant_id TEXT NOT NULL,source_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),target_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),
 mode TEXT NOT NULL CHECK(mode IN('manual','auto')),delay_minutes INTEGER NOT NULL CHECK(delay_minutes BETWEEN 1 AND 1440),
 owner_id INTEGER NOT NULL REFERENCES staff(id),outage_since_ms INTEGER,revision INTEGER NOT NULL DEFAULT 1,CHECK(source_id<>target_id)
);
