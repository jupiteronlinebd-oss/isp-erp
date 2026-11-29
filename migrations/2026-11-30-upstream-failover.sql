CREATE TABLE IF NOT EXISTS upstream_failover_rules (
 tenant_id TEXT NOT NULL, rule_key TEXT NOT NULL, label TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 primary_device INTEGER NOT NULL REFERENCES network_devices(id),primary_if INTEGER NOT NULL,
 backup_device INTEGER NOT NULL REFERENCES network_devices(id),backup_if INTEGER NOT NULL,
 ceiling_mbps REAL,revision INTEGER NOT NULL DEFAULT 1,updated_by INTEGER NOT NULL REFERENCES staff(id),
 PRIMARY KEY(tenant_id,rule_key),CHECK(primary_device<>backup_device OR primary_if<>backup_if)
);
CREATE TABLE IF NOT EXISTS upstream_failover_receipts (
 tenant_id TEXT NOT NULL,rule_key TEXT NOT NULL,revision INTEGER NOT NULL,source_stamp TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('primary','backup','held')), observed_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(tenant_id,rule_key,revision,source_stamp),
 FOREIGN KEY(tenant_id,rule_key) REFERENCES upstream_failover_rules(tenant_id,rule_key) ON DELETE CASCADE
);
