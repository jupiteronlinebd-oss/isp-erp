-- The frozen Agent poll updates updated_at with each heartbeat. Preserve the
-- last configuration change separately so polling cannot invalidate another
-- enabled transport's successful check. No tokens or device data are changed.
ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_config_at TEXT;
UPDATE erp_mikrotik_routers SET connection_config_at=updated_at WHERE connection_config_at IS NULL;
