-- Additive, idempotent OLT vendor discovery records for JupiterBD's actual vendor families.
-- No SNMP OIDs or credentials are guessed. These profiles remain DISCOVERY ONLY.
-- Applied in production only through the isolated [olt-vendor-profiles-only] deploy step.
-- Do not overwrite verified model-specific profiles or activate polling.

INSERT OR IGNORE INTO olt_vendor_profiles
  (vendor_key, display_name, model_pattern, snmp_version_support, profile_status, notes)
VALUES
  ('cdata', 'C-Data', '*', 'v2c,v3', 'discovery_only',
   'Manufacturer family only. Verify exact model/firmware MIB, GPON versus EPON indices, ONU status and optical scaling.'),
  ('vsol', 'VSOL', '*', 'v2c,v3', 'discovery_only',
   'Manufacturer family only. Verify exact VSOL model/firmware MIB, PON/ONU keys and optical dBm scaling.'),
  ('bdcom', 'BDCOM', '*', 'v2c,v3', 'discovery_only',
   'Manufacturer family only. BDCOM GPON and EPON MIBs differ; verify true status enum and power format.'),
  ('richerlink', 'RicherLink', '*', 'v2c,v3', 'discovery_only',
   'Manufacturer family only. Obtain verified per-model MIB and confirm SNMP GET/WALK values.'),
  ('ecom', 'Ecom', '*', 'v2c,v3', 'discovery_only',
   'Reported to resemble C-Data OLT. Keep independent vendor identity; reuse C-Data SNMP OIDs only after verifying matching model, MIB, indices, status enums and optical scaling.');
