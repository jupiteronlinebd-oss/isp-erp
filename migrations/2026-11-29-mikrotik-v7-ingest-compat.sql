
-- Apply after mikrotik-v7-identity-lock; explicit enrollment only.
-- No existing router, credential, legacy endpoint, or command is migrated.
ALTER TABLE mikrotik_v7_identity_locks ADD COLUMN expected_serial_kind TEXT CHECK(expected_serial_kind IN ('routerboard','software-id'));
ALTER TABLE mikrotik_v7_identity_locks ADD COLUMN router_clock_timezone TEXT;
ALTER TABLE mikrotik_v7_identity_locks ADD COLUMN pppoe_event_id TEXT;
ALTER TABLE mikrotik_v7_identity_locks ADD COLUMN pppoe_observed_at TEXT;
ALTER TABLE mikrotik_v7_identity_locks ADD COLUMN pppoe_active_count INTEGER CHECK(pppoe_active_count>=0);
ALTER TABLE mikrotik_v7_identity_locks ADD COLUMN pppoe_total_count INTEGER CHECK(pppoe_total_count>=0);
-- A separate authorized backup request is required. No automatic jobs are
-- seeded, and an upload with an uncertain outcome is never retried blindly.
CREATE TABLE IF NOT EXISTS mikrotik_v7_export_requests(
 tenant_id TEXT NOT NULL,
 router_id INTEGER NOT NULL,
 request_id TEXT NOT NULL UNIQUE CHECK(length(request_id)=36),
 requested_by INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 requested_at_ms INTEGER NOT NULL,
 expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>requested_at_ms AND expires_at_ms-requested_at_ms<=300000),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','receiving','stored','uncertain','cancelled')),
 receipt_json TEXT CHECK(receipt_json IS NULL OR json_valid(receipt_json)),
 completed_at_ms INTEGER,
 PRIMARY KEY(tenant_id,router_id,request_id),
 FOREIGN KEY(tenant_id,router_id) REFERENCES mikrotik_v7_identity_locks(tenant_id,router_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS mikrotik_v7_export_active ON mikrotik_v7_export_requests(tenant_id,router_id) WHERE status IN ('pending','receiving','uncertain');
