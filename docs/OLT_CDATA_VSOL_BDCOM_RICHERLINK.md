# JupiterBD OLT brands: C-Data, VSOL, BDCOM, RicherLink and Ecom

These are five **discovery-only** vendor families. This profile seed is not proof that any ONUs are online; it does not change OLT settings, MikroTik RouterOS, PPPoE, customer mappings, existing collectors or SNMP credentials.

| Vendor | Generic metadata | Optical readiness |
| --- | --- | --- |
| C-Data | `cdata` | Requires verified per-model GPON or EPON MIB, OID and power units |
| VSOL | `vsol` | Requires verified per-model MIB, ONU/PON index format and RX/TX units |
| BDCOM | `bdcom` | Requires verified per-model GPON/EPON MIB, online/LOS enums, power scaling |
| RicherLink | `richerlink` | Requires verified per-model MIB and true ONU optical values |
| Ecom | `ecom` | Operator reports C-Data-like behavior; use the same C-Data SNMP profile only if real model/firmware MIB, PON/ONU index, status enums and RX/TX optical scaling all match |

Run the additive `0125_olt_four_vendor_discovery_profiles.sql` only via the isolated production step `[olt-vendor-profiles-only]` together with `[skip-db-migrations]`. Existing verified profiles are preserved with `INSERT OR IGNORE`. There are no OID literals or automatic polling. **Ecom is a separate vendor identity**, even when testing a compatible C-Data family profile; neither real-time compatibility nor live ONU data is claimed without observed SNMP values.

The release file retains its original name `0125_olt_four_vendor_discovery_profiles.sql` to avoid breaking the already-configured isolated deployment step. Its insert-only contents now cover five vendor families.

## Validate existing OLT SNMP connectivity using the Windows GitHub runner

1. Use an **existing** authorized SNMPv2c read-only community or SNMPv3 SHA/AES authPriv account; do not enable or reconfigure SNMP just for this test.
2. In **GitHub repository → Settings → Secrets and variables → Actions**, add `OLT_SNMP_COMMUNITY` (v2c), or `OLT_SNMP_V3_USER`, `OLT_SNMP_AUTH_KEY` and `OLT_SNMP_PRIV_KEY` (v3). Do not reuse `OLT_COLLECTOR_TOKEN`: that secret is for the HTTPS receiver, not the OLT.
3. Run **Actions → OLT SNMP Windows read-only preflight** with a single **verified reachable LAN SNMP host** and the correct UDP port (often 161). Different public web-management ports on one shared IP do not identify different OLTs.
4. If the standard GET succeeds, inspect `sysDescr`, `sysObjectID`, `sysName` to identify vendor/model. Do this separately for each unique OLT SNMP endpoint; if the result only gives generic identity, consult the exact device hardware and firmware documentation rather than guessing.
5. Match a read-only model-specific SNMP WALK to the OLT's own ONU list. Verify status enum including LOS, table index stability, PON-to-ONU association, RX/TX optical raw units and conversion. Never copy an OID from another model just because the vendor is the same.
6. Populate `scripts/olt-snmp-readonly.example.json` privately with the ERP `device_id`, reachable `host`, approved existing SNMP account and **verified** `columns.pon` and `columns.onu` OIDs.
7. Only then start `scripts/olt-snmp-readonly-collector.mjs` as a separately approved long-lived Windows process on a machine that reaches OLT UDP/161 and `https://erp.jupiterbd.net/api/olt/collector`. A GitHub workflow run is a one-time check, not a permanent monitoring service.

## Validation limits

The GitHub-connected API cannot read Worker secrets, discover local management IPs or access the local Windows SNMP path. Deployment of this metadata therefore cannot certify optical measurements or start ongoing monitoring. The ERP Optical Monitoring page shows fresh PON/ONU samples only after real authenticated collector readings arrive; old/missing samples must remain **Stale / Not connected**, never fabricated **Offline**.

If the operator does not already have read-only SNMP access, stop and obtain the authorized credentials/OLT MIB from the vendor before attempting further activation.
