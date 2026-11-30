CREATE TABLE IF NOT EXISTS router_delivery_settings (
 router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 mode TEXT NOT NULL CHECK(mode IN('auto','manual','strict')), revision INTEGER NOT NULL DEFAULT 1,
 released_command_id INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS router_manual_versions(
 router_id INTEGER NOT NULL REFERENCES router_delivery_settings(router_id),customer_id INTEGER NOT NULL REFERENCES customers(id),
 version INTEGER NOT NULL,PRIMARY KEY(router_id,customer_id)
);
-- Supplement the existing versioned connection-control and agent queues with REST retry metadata.
CREATE TABLE IF NOT EXISTS router_rest_retries(
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id),customer_id INTEGER NOT NULL REFERENCES customers(id),
 username TEXT NOT NULL,enabled INTEGER NOT NULL,provision INTEGER NOT NULL,control_version INTEGER NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1,approved_revision INTEGER NOT NULL DEFAULT 0,next_try_ms INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(router_id,customer_id)
);
