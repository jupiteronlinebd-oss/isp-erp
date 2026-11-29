INSERT OR IGNORE INTO olt_vendor_profiles
  (vendor_key,display_name,model_pattern,snmp_version_support,profile_status,notes)
VALUES ('huawei','Huawei','*','v2c,v3','discovery_only',
  'Use verified model and firmware MIBs for GPON/EPON keys, status, optical power units and ONU distance.');
