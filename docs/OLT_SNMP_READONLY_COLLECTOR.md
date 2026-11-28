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
2. Obtain the OLT's exact vendor/model/firmware MIB and test read-only SNMP GET/WALK results. Confirm how its vendor encodes PON status, ONU online/offline/LOS status, stable ONU key, PON index and RX/TX optical power scaling. An example column only after verification might look like: {"field":"status","oid":"1.3.VERIFIED_VENDOR_OID","value_map":{"1":"online","2":"offline","3":"los"}}. This is a template, NOT a valid MIB/OID. Never infer vendor-specific enum meanings. Optical columns must contain numeric decimal readings with a verified finite nonzero scale (default 1); malformed, hex-encoded or out-of-range readings are omitted, not converted to zero. A measured zero is still a valid numeric observation. Verify any vendor-specific numeric sentinel codes against the actual MIB before enabling a column.
3. Confirm an existing authorized read-only SNMP account. SNMPv3 authPriv (SHA/AES) is preferred. SNMPv2c can be used only in an already-protected private network with an approved read-only community. Do not enable SNMP or change OLT ACLs/router firewall without operator approval.
4. On the approved collector host (not the protected Proxmox VM), install Node.js 20+ and the net-snmp package with npm install net-snmp. Copy the collector script, its sibling `scripts/snmp-collector-delivery.mjs` and private config, replacing host/device_id and filling the verified PON/ONU column lists. Do not deploy the Node script to Cloudflare Workers or run it on the MikroTik router.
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
## Oracle Ubuntu host deployment (selected target)

The approved collector host is the **Oracle Ubuntu Server**, not Proxmox. The
repository includes a hardened systemd unit at
`scripts/systemd/jupiterbd-olt-collector.service`. This is a deployment
template; committing it does **not** install or start the service remotely.

1. Verify Oracle Ubuntu can reach each OLT management IP on UDP/161, through an
   authorized private route/VPN when needed. Public Internet access alone is
   insufficient for private OLT IPs. Confirm outbound HTTPS to
   `erp.jupiterbd.net`.
2. Install Node.js 20+ and `net-snmp` on Oracle Ubuntu. Create a dedicated
   unprivileged `jupiter-olt` service account, and place the collector script
   and its Node dependencies under `/opt/jupiterbd-olt`.
3. Put a **private** JSON configuration at
   `/etc/jupiterbd/olt-collector.json` based on the example, using actual ERP
   device IDs and vendor-verified read-only OIDs. Place
   `OLT_COLLECTOR_TOKEN` and SNMP credential environment variables in
   `/etc/jupiterbd/olt-collector.env`, readable only by the service account
   and administrators. Never commit those values.
4. Provision the matching `OLT_COLLECTOR_TOKEN` as a Cloudflare Worker secret
   through the approved deployment credentials, and confirm the required
   existing D1 schema is present **before** enabling delivery. Do not run
   general migrations automatically.
5. Copy the systemd unit to
   `/etc/systemd/system/jupiterbd-olt-collector.service`, run
   `sudo systemctl daemon-reload`, then enable/start it only after the
   connectivity, secrets, schema, and MIB checks succeed:
   `sudo systemctl enable --now jupiterbd-olt-collector`.
6. Inspect `sudo systemctl status jupiterbd-olt-collector` and
   `sudo journalctl -u jupiterbd-olt-collector -n 100 --no-pager`.
   Verify received samples and timestamps in the ERP OLT Monitoring page.

**Do not start the service with placeholder OIDs, device IDs, or credentials.**
No inbound public SNMP port needs to be opened on Oracle Ubuntu.

## Oracle Ubuntu read-only readiness check

After placing the approved files on Oracle Ubuntu, run
`bash scripts/oracle-ubuntu-olt-preflight.sh` from the repository checkout.
This checks local Node.js, installed collector/dependency, protected
configuration-file presence, and the systemd unit. Exit code 2 means one or
more installation prerequisites remain pending. It does not print credentials,
probe OLTs, modify the host, or prove the collector is online. Private network
reachability, vendor MIB mappings, Cloudflare secret and production D1 schema
must still be verified separately.

## Oracle Ubuntu guarded installer

From a complete repository checkout **on the authorized Oracle Ubuntu host**:

```bash
sudo bash scripts/install-oracle-ubuntu-olt.sh
bash scripts/oracle-ubuntu-olt-preflight.sh
```

The installer requires Node.js 20+, npm, and systemd; creates a dedicated
`jupiter-olt` service user; installs the script and isolated `net-snmp`
dependency; creates private configuration placeholders only when absent; and
installs the systemd unit without enabling or starting it. It refuses to
overwrite a different existing systemd unit. The installer **requires** an existing, operator-reviewed\n`/opt/jupiterbd-olt/package-lock.json` before running `npm ci`; it fails closed\nif no lockfile exists. Prepare and review the lockfile for the isolated\n`/opt/jupiterbd-olt/package.json` first. Do not use an unreviewed dependency\nresolution in production.

**Not automatic:** OLT vendor MIBs, secrets, Cloudflare D1 schema, private
network routing, and production service activation require authorized
operator verification. Placeholder configuration must never be treated as
working live monitoring.

## Validate OLT configuration before service activation

On Oracle Ubuntu, after installing the repository scripts and filling in the
private configuration, run:

```bash
python3 scripts/validate-oracle-olt-config.py /etc/jupiterbd/olt-collector.json
```

The validator rejects example management IPs, missing OLT IDs, empty vendor
columns, invalid SNMP ports, unverified/placeholder OID syntax, and invalid
status maps or environment-variable references. It does **not** establish that
the chosen vendor OIDs actually mean the stated status or optical units.
Confirm these using read-only SNMP walks against the exact firmware. Keep the
service disabled until the secret, D1 schema and private network are ready.

Delivery uses the same authenticated endpoint and identical source timestamp on bounded transient retries (up to three attempts). Success requires a matching device ID, accepted count and timestamp in the ERP JSON ACK. Exhausted retries are reported, not claimed as durable delivery; a persistent outage spool is still separate work. Copy the sibling delivery helper alongside the collector before an approved installation.

## Optional universal access-path selection (code only)
The existing collector can use one or two explicitly configured IPv4 `access_paths` per OLT. Each entry is `{"mode":"private","host":"VERIFIED_PRIVATE_IPV4","port":161}` or `{"mode":"dst_nat","host":"VERIFIED_PUBLIC_IPV4","port":1161}` (placeholders, not live endpoints). Top-level host/port must match the first path; order is operator preference. Supply independently verified `expected_sys_name` and `expected_sys_object_id`, confirm the device mapping uniquely against the inventory, and use the same authorized read-only credentials for both paths. sysName/sysObjectID alone are not unique device identifiers. Private routes may be via approved VPN or LAN. Public DST-NAT is allowed for explicit paths only with SNMPv3 authPriv; restrict router source and device ACL, never expose v2c over the internet. A private backup requires an independently verified route. A timeout/unreachable error can try the alternative; auth/config/identity errors stop. Each poll returns one complete sample, not a merge of two paths. Existing host/port-only configuration remains compatible. This does not enable NAT, VPN, collector services, router-side SNMP queries, or automatic provisioning. A device behind CGNAT without an approved path can still use existing router outbound discovery/telemetry; optical polling requires a verified private route or separately reviewed router-side SNMP implementation. Verify live prerequisites before activation.

## ERP connection editor
From OLT/Switch inventory choose Connection Settings to open the same device in NMS. The form edits host, SNMP UDP port, mode and masked read-only credentials using the existing encrypted NMS store. A changed host or SNMP version requires new credentials, and edits of path or credentials require polling paused before saving. Saving direct or private/VPN mode only stores configuration; it does not push a new Oracle collector JSON or test device reachability. Existing agent polling still requires an assigned authenticated agent. Future work: scoped Oracle credential/config delivery, versioned candidate/active settings, verified test ACK, rollback/failover, approved activation and MIB profiles. Keep current production service unchanged until these gates pass.


## ERP-managed Oracle permission and automatic configuration pull
In NMS → Devices & agent → Connection Settings, save the device in direct SNMP (public OLT/Switch SHA1/AES authPriv only) or private/VPN (OLT/Switch v2c/v3) with polling paused. In **Oracle Collector · Configuration Sync**, an administrator generates a one-time Oracle key, grants/revokes each device, enters independently verified sysName/sysObjectID, and authorizes the current saved revision for a test. Replacing the Oracle key explicitly invalidates all previous Oracle grants; no RouterOS token is changed. After the authorized collector reports a fresh matching identity test, the admin may approve that exact revision. The grant binds current device ID, branch/POP, host/port/mode, SNMP version and encrypted credential. A later edit invalidates it until reauthorized. Admin views and audits do not expose stored secrets.
On the existing authorized collector, provision the one-time key in the protected environment as `JUPITER_ORACLE_CONFIG_TOKEN`. For each previously validated local device record set `"oracle_sync":"test"` and its independently verified `expected_sys_name` and `expected_sys_object_id`. The existing polling loop pulls only that granted device from the fixed HTTPS ERP endpoint, verifies the pinned identity using read-only GET, and sends a revision-bound ACK. In test mode no monitoring samples are sent. Only after explicit approval and local configuration review may `"oracle_sync":"collect"` be used; both local mode and ERP approval are required. Managed collection also requires `oracle_spool_directory`: an absolute, existing directory owned by the collector service user, with no group or other permissions (for example mode 0700). The existing collector persists one poll before delivery and drains it before measuring another; failed, expired or revision-mismatched batches remain for review. A managed-only collector does not require the legacy `OLT_COLLECTOR_TOKEN`; if any legacy devices share the process, that token remains required. Do not put credentials in the spool or change source timestamps to force replay. Missing, changed, revoked or unreachable config fails closed for opted-in devices, without legacy fallback. During previously approved managed collection, a transient SNMP transport timeout/unreachable error stops that poll without revoking the approval or sending a test ACK. A later cycle must fetch the exact approved configuration again and verify device identity before any new measurement or upload. Explicit test failures, authentication failures and identity mismatches still send failed ACKs. The existing local OLT vendor MIB columns and independent identity pins are still required; this does not provision new devices, a VPN, host services, or migrate active production settings. An already working legacy collector should not be opted in until cutover validation is complete. Switch v2c remains supported for private paths; opt-in v3 requires the local version, explicit identity pin and, for a public path, verified source restriction and matching local endpoint as described in the Switch setup guide. Automatic private API-SSL router config pull, multiple path management in ERP, long-outage replay/replication and real live verification remain separate work.
