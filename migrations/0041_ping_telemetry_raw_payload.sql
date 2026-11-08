-- Preserve the exact authenticated MikroTik ping event body for audit/debugging.
-- Additive migration: existing telemetry rows and all ERP records remain unchanged.
ALTER TABLE network_router_ping_samples ADD COLUMN raw_payload TEXT;
