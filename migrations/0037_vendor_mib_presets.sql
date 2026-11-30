-- OLT MIB catalog. Public protocol templates contain no installation data.
CREATE VIEW IF NOT EXISTS network_olt_mib_templates AS
WITH common(oid_map) AS (VALUES (
'{
  "health.description": {
    "oid": "1.3.6.1.2.1.1.1.0"
  },
  "health.uptime": {
    "oid": "1.3.6.1.2.1.1.3.0"
  },
  "port.name": {
    "oid": "1.3.6.1.2.1.31.1.1.1.1"
  },
  "port.kind": {
    "oid": "1.3.6.1.2.1.2.2.1.3",
    "values": {
      "250": "pon",
      "266": "pon",
      "268": "pon"
    }
  },
  "port.oper": {
    "oid": "1.3.6.1.2.1.2.2.1.8",
    "values": {
      "1": "up",
      "2": "down",
      "7": "down"
    }
  },
  "port.admin": {
    "oid": "1.3.6.1.2.1.2.2.1.7",
    "values": {
      "1": "up",
      "2": "down"
    }
  },
  "port.description": {
    "oid": "1.3.6.1.2.1.31.1.1.1.18"
  }
}'
)), vendor(profile_key,label,notes,extensions) AS (VALUES
  ('ECOM_GPON', 'ECOM GPON', 'SNMPv2-MIB / IF-MIB. Add optical and ONU bindings from the exact ECOM firmware MIB.', '{}'),
  ('ECOM_EPON', 'ECOM EPON', 'IF-MIB / RFC 4837 MPCP (where implemented).', '{"onu.mac":{"oid":"1.3.6.1.2.1.155.1.1.1.1.6"},"onu.oper":{"oid":"1.3.6.1.2.1.155.1.1.1.1.7","values":{"1":"offline","3":"online"}}}'),
  ('CDATA_GPON', 'C-Data GPON', 'CDATA-GPON-MIB (34592.1.5). Optical columns require numeric dBm output.', '{"onu.serial":{"oid":"1.3.6.1.4.1.34592.1.5.1.1.2.18.1.1.4"},"onu.oper":{"oid":"1.3.6.1.4.1.34592.1.5.1.1.2.18.2.1.1","values":{"1":"online","2":"offline"}},"onu.description":{"oid":"1.3.6.1.4.1.34592.1.5.1.1.2.18.2.1.5"},"onu.rx":{"oid":"1.3.6.1.4.1.34592.1.5.1.1.2.18.6.1.4"},"onu.tx":{"oid":"1.3.6.1.4.1.34592.1.5.1.1.2.18.6.1.2"}}'),
  ('CDATA_EPON', 'C-Data EPON', 'FD-ONU-MIB (FD-series EPON).', '{"onu.serial":{"oid":"1.3.6.1.4.1.34592.1.3.4.1.1.3"},"onu.mac":{"oid":"1.3.6.1.4.1.34592.1.3.4.1.1.7"},"onu.oper":{"oid":"1.3.6.1.4.1.34592.1.3.4.1.1.11","values":{"2":"offline","3":"online"}}}'),
  ('SYROTECH_EPON', 'SyroTech EPON', 'V1600D-compatible EPON firmware only.', '{"onu.pon":{"oid":"1.3.6.1.4.1.37950.1.1.5.12.1.25.1.1"},"onu.mac":{"oid":"1.3.6.1.4.1.37950.1.1.5.12.1.25.1.5"},"onu.oper":{"oid":"1.3.6.1.4.1.37950.1.1.5.12.1.25.1.4","values":{"0":"offline","1":"online"}}}'),
  ('HUAWEI', 'Huawei', 'HUAWEI-XPON-MIB (GPON).', '{"onu.oper":{"oid":"1.3.6.1.4.1.2011.6.128.1.1.2.46.1.15","values":{"1":"online","2":"offline"}}}'),
  ('ZTE', 'ZTE', 'ZTE-AN-GPON-SERVICE-MIB.', '{"onu.serial":{"oid":"1.3.6.1.4.1.3902.1082.500.10.2.3.3.1.6"}}'),
  ('BDCOM', 'BDCOM', 'NMS-EPON-ONU (BDCOM EPON).', '{"onu.mac":{"oid":"1.3.6.1.4.1.3320.101.10.1.1.3"}}'),
  ('VSOL', 'VSOL', 'V1600D-MIB (V-SOLUTION EPON).', '{"onu.pon":{"oid":"1.3.6.1.4.1.37950.1.1.5.12.1.25.1.1"},"onu.mac":{"oid":"1.3.6.1.4.1.37950.1.1.5.12.1.25.1.5"},"onu.oper":{"oid":"1.3.6.1.4.1.37950.1.1.5.12.1.25.1.4","values":{"0":"offline","1":"online"}}}')
)
SELECT profile_key, label, notes, json_patch(common.oid_map,vendor.extensions) AS oid_map FROM vendor CROSS JOIN common;

CREATE TABLE IF NOT EXISTS network_olt_vendor_profiles (
  tenant_id TEXT NOT NULL, profile_key TEXT NOT NULL, label TEXT NOT NULL COLLATE NOCASE,
  template_key TEXT, notes TEXT NOT NULL DEFAULT '', oid_map TEXT NOT NULL CHECK(json_type(oid_map)='object'),
  created_by INTEGER, PRIMARY KEY(tenant_id,profile_key), UNIQUE(tenant_id,label)
);

INSERT OR IGNORE INTO network_olt_vendor_profiles (tenant_id,profile_key,label,template_key,notes,oid_map)
SELECT i.tenant_id,t.profile_key,t.label,t.profile_key,t.notes,t.oid_map
FROM reseller_wallet_installation i CROSS JOIN network_olt_mib_templates t WHERE i.singleton=1;

ALTER TABLE network_olt_switches ADD COLUMN vendor_profile_key TEXT;
