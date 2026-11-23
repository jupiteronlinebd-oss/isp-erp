-- Add display/configuration metadata to the existing OLT/Switch inventory.
-- Actual PON ports remain authoritative in olt_pon_ports; this is the expected
-- chassis count and does not create synthetic PON rows.
ALTER TABLE network_devices ADD COLUMN pon_port_count INTEGER NOT NULL DEFAULT 0
  CHECK (pon_port_count >= 0 AND pon_port_count <= 512);
