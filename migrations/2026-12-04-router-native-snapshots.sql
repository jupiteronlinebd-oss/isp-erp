CREATE TABLE IF NOT EXISTS router_native_snapshots (
 tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 router_id INTEGER NOT NULL REFERENCES erp_mikrotik_routers(id), request_id TEXT PRIMARY KEY,
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),created_by INTEGER NOT NULL REFERENCES staff(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS router_native_snapshots_list ON router_native_snapshots(tenant_id,router_id,created_at DESC);
