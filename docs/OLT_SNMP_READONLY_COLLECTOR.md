# OLT SNMP read-only collector (Cloudflare + CGNAT)

JupiterBD ERP adds measured PON/ONU status without using an OLT API or changing existing devices. A LAN-side reader queries OLT SNMP and pushes readings over outbound HTTPS to Cloudflare. Existing MikroTik Router Agent, PPPoE telemetry, inventory, and manual PON/customer mappings are not modified.

## Architecture

- Receiver: POST /api/olt/collector with a Bearer OLT_COLLECTOR_TOKEN Cloudflare Worker secret (minimum 32 characters). Without it the receiver responds HTTP 503. No default token is included.
- ERP viewer: /network/olt-snmp-monitoring. Access requires network.olt.view and is scoped by staff Branch/POP. It shows router evidence from existing assignments or recent LLDP/MNDP observations; conflicts are flagged, and no router assignment is overwritten.
- Database: uses the existing olt_connector_configs and olt_connector_samples tables from migrations/0042_universal_olt_connectors.sql. Ensure that migration has been applied to the production D1 instance before enabling delivery.
- Collector: scripts/olt-snmp-readonly-collector.mjs, intended for a separate, already-available trusted device that can access private OLT management IPs over UDP 161 and outbound HTTPS. Cloudflare Workers cannot directly poll private OLT SNMP/UDP.
- Vendor configuration: scripts/olt-snmp-readonly.example.json. Its OID columns intentionally start EMPTY; do not claim an OLT/ONU is online or LOS without actual verified MIB data.

## Installation and activation

1. Register the OLT and Branch/POP in ERP OLT Settings, and note its ERP inventory device ID. Do not guess OLT identity from shared management IPs.
2. Obtain the OLT's exact vendor/model/firmware MIB and test read-only SNMP GET/WALK results. Confirm how its vendor encodes PON status, ONU online/offline/LOS status, stable ONU key, PON index and RX/TX optical power scaling. An example column only after verification might look like: {"field":"status","oid":"1.3.VERIFIED_VENDOR_OID","value_map":{"1":"online","2":"offline","3":"los"}}. This is a template, NOT a valid MIB/OID. Never infer vendor-specific enum meanings.
3. Confirm an existing authorized read-only SNMP account. SNMPv3 authPriv (SHA/AES) is preferred. SNMPv2c can be used only in an already-protected private network with an approved read-only community. Do not enable SNMP or change OLT ACLs/router firewall without operator approval.
4. On the approved collector host (not the protected Proxmox VM), install Node.js 20+ and the net-snmp package with npm install net-snmp. Copy the collector script and private config, replacing host/device_id and filling the verified PON/ONU column lists. Do not deploy the Node script to Cloudflare Workers or run it on the MikroTik router.
5. Create a random, independent HTTPS receiver token of at least 32 characters. Configure it as the Cloudflare Worker secret OLT_COLLECTOR_TOKEN, and set the exact same value in the collector machine's protected environment. Never commit tokens or SNMP passwords. Set OLT_SNMP_AUTH_KEY and OLT_SNMP_PRIV_KEY or the equivalent environment variable names referenced by the JSON configuration.
6. Start the reader on the collector machine with: node olt-snmp-readonly-collector.mjs /private/path/collector.json. Use a local process supervisor only with operator approval. No equipment changes are performed by this ERP code.
7. In ERP, open OLT Optical Monitoring from the sidebar, OLT Dashboard, or OLT Settings. Confirm actual status, optical dBm values, PON identifiers and receiver timestamps against the OLT read-only SNMP output.

## Safety and monitoring semantics

- The script ONLY calls session.subtree (read-only SNMP walks using GET-NEXT/GET-BULK). It never sends SNMP SET, CLI commands, configuration pushes, router scripts or device discovery scans.
- The receiver accepts 1–150 readings per request and checks authentication, content size, registered OLT ID, timestamps, key syntax, status enums and numeric power ranges. It never writes legacy pon_port_customers or router mappings.
- Only measurements with source and receipt timestamps within 5 minutes count as current. Missing, invalid or old data is Stale / Not connected, NOT Offline. Last recorded optical power may be visible with its older timestamp.
- Source data can be received only after the collector configuration has actual vendor-verified OIDs; an empty example configuration deliberately publishes nothing.
- Router-wise labels use only existing network_ingest_device_map assignments and fresh olt_router_observations. A physical OLT behind a switch or L3 hop may not be directly discovered. Conflicting assignments and observations require verification.
- A successful POST proves only authenticated ingestion, not that the real optical condition or physical uplink was verified. Compare measurements against the OLT and do not confuse MikroTik PPPoE online state with ONU optical online state.

## Pre-live checks

- With no Worker secret, POST fails 503. With a bad secret, POST fails 401. A good secret and nonexistent device ID must not be accepted.
- Check that the existing migration 0042 is in production and that the legitimate OLT inventory ID has a management host set.
- For a verified MIB profile, compare one real PON status, ONU status/LOS and RX/TX power against the direct OLT read-only SNMP output.
- Stop the collector for over five minutes and verify the displayed status becomes Stale rather than Offline.
- Confirm no changes to existing JOS-R5 schedulers, MikroTik credentials, customer billing records or PON inventory/history.

GitHub changes alone do not deploy the Worker, configure its token, provision an independent LAN reader or verify vendor OIDs. Those prerequisites must be completed before live ONU optical readings can appear.