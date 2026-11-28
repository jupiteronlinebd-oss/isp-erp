-- Add requested manufacturer families to the existing OLT catalog.
-- Discovery metadata only: no guessed CLI, OIDs, power scaling or write grants.
-- Never replace existing reviewed profiles.
INSERT OR IGNORE INTO olt_vendor_profiles
 (vendor_key,display_name,model_pattern,snmp_version_support,profile_status,notes)
VALUES
 ('huawei','Huawei','*','v2c,v3','discovery_only','Verify exact SmartAX model, firmware, GPON/EPON indexing and MIB before enabling polling.'),
 ('hsgq','HSGQ','*','v2c,v3','discovery_only','Obtain model-specific MIB and read-only CLI evidence.'),
 ('corelink','CoreLink','*','v2c,v3','discovery_only','Obtain model-specific MIB and read-only CLI evidence.'),
 ('solitine','Solitine','*','v2c,v3','discovery_only','Obtain model-specific MIB and read-only CLI evidence.');
