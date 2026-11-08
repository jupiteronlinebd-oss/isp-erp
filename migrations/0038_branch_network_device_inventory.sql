-- Extend the existing network_devices inventory table without replacing legacy device data.
-- Older installations already have network_devices(type, brand, ip_address, ...).
ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL;
ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id INTEGER REFERENCES pops(id) ON DELETE SET NULL;

ALTER TABLE network_devices ADD COLUMN device_type TEXT;
ALTER TABLE network_devices ADD COLUMN vendor TEXT;
ALTER TABLE network_devices ADD COLUMN management_host TEXT;
ALTER TABLE network_devices ADD COLUMN management_port INTEGER;
ALTER TABLE network_devices ADD COLUMN branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL;
ALTER TABLE network_devices ADD COLUMN pop_id INTEGER REFERENCES pops(id) ON DELETE SET NULL;
ALTER TABLE network_devices ADD COLUMN created_by INTEGER REFERENCES staff(id);

UPDATE network_devices
SET device_type = CASE
  WHEN lower(COALESCE(type,'')) IN ('olt','switch') THEN lower(type)
  ELSE 'switch'
END
WHERE device_type IS NULL;

UPDATE network_devices
SET vendor = COALESCE(vendor, brand),
    management_host = COALESCE(management_host, ip_address)
WHERE vendor IS NULL OR management_host IS NULL;

CREATE INDEX IF NOT EXISTS idx_network_devices_branch_type ON network_devices(branch_id,device_type,status);
