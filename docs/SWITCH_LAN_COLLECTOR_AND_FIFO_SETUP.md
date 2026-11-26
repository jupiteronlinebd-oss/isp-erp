# JupiterBD ERP — OLT/Switch Discovery and Read-only Switch SNMP LAN Setup

## Deployment

ERP inventory/discovery: https://erp.jupiterbd.net/modules/network
Registered switches: https://erp.jupiterbd.net/modules/switches
Port grid: /network/switch/ACTUAL_REGISTERED_SWITCH_ID

All existing OLT/router records remain preserved. Device Delete means archive.
Discovery candidate approval is manual. ARP/MAC presence is not proof of device identity or physical topology.

## A. Router Agent 1.19

1. In /modules/mikrotik select your existing authorized MikroTik router.
2. Use **Upgrade Agent 1.19 / Stage Key**. This generates an installer for the dedicated JOS Router Agent script.
3. Apply the installer on RouterOS only during an approved maintenance window. GitHub deployment **does not install scripts on private LAN routers**.
4. Verify the reported 1.19 agent version, Last Discovery, and Candidates under /modules/network. A routed OLT may not be advertised as a direct MikroTik neighbor.

## B. Read-only Switch SNMP v2c LAN collector

The Cloudflare Worker cannot poll a private UDP/161 endpoint directly. Run the collector on a trusted always-on Windows/Linux machine with access to the switch management LAN.

Files:
- scripts/switch-snmp-readonly-collector.mjs
- scripts/switch-snmp-readonly.example.json

The example host (192.0.2.10) and device ID (1) are placeholders, NOT real registered devices.

1. Configure an existing dedicated read-only SNMPv2c community with switch-side ACL restricting it to GET / GETNEXT / GETBULK from the collector IP. SNMP SET/write must be forbidden on the switch.
2. On Cloudflare, configure a strong 32+ character Worker secret named SWITCH_COLLECTOR_TOKEN. An authorized operator can use: npx wrangler secret put SWITCH_COLLECTOR_TOKEN
3. On the LAN machine, install Node 22+ and the local collector dependency: npm install --no-save net-snmp
4. Copy the example JSON to scripts/switch-collector.local.json (git-ignored). Enter the actual ERP Switch ID, management IP, port and read-only community environment variable *name*. Do not put secret values in files.
5. For an authorized Windows PowerShell session:

       $env:SWITCH_COLLECTOR_TOKEN = "<Cloudflare collector token, pasted locally>"
       $env:SWITCH_SNMP_COMMUNITY = "<dedicated read-only v2c community>"
       node scripts/switch-snmp-readonly-collector.mjs scripts/switch-collector.local.json

   Do not share these values in chat or commit them. Use a dedicated service account and secret manager for unattended operation.
6. Open /network/switch/ACTUAL_REGISTERED_SWITCH_ID; verify last sample freshness, ifAlias, status and RX/TX. Rates require at least two samples. A stale sample must not be mistaken for a live link-down state.

## C. CCTV-style FIFO (not 7-day deletion)

- Latest switch-port status is one UPSERT per port; never part of FIFO deletion.
- Historical switch traffic is capped by an SQLite AFTER INSERT oldest-first FIFO trigger. Default global cap: 160,000 traffic samples. There is **no fixed 7-day purge**.
- The separate daily GitHub Actions workflow D1 Switch CCTV FIFO storage guard queries the actual Cloudflare D1 file_size. At >=400,000,000 bytes it prunes at most 1,000 oldest switch-traffic history samples per run and can lower the FIFO cap to as low as 1,000. It never deletes customers, invoices, payments, routers, OLT records, or latest port snapshots.
- SQLite may reuse freed file pages without reducing file_size immediately. Thus the 400 MB policy is a **best-effort soft guard, not a hard guarantee**. The workflow requires existing Cloudflare API credentials and an online self-hosted runner.

## D. Safety / missing infrastructure

ERP SNMP community settings are encrypted in D1; they are *not automatically distributed* to the separate LAN collector. The collector reads its own local environment secrets.
The repository and Cloudflare deployment cannot confirm the real SNMP access or automatically start a Windows service on a private PC.
No Proxmox VM, RouterOS device, switch SNMP ACL, or existing LAN service is modified by these GitHub updates.

Keep `scripts/snmp-collector-delivery.mjs` beside the existing switch collector when staging files. The authenticated HTTP sender retries transient failures up to three attempts with the original timestamp, and requires an exact ERP batch ACK. A failed or truncated SNMP walk must not be presented as a complete poll. Durable retention across process restarts is not provided by this in-process delivery helper.

## Optional alternate private path
The existing v2c collector may use one or two explicit private IPv4 `access_paths` with `mode:"private"`, host and port. Supply verified `expected_sys_name` and `expected_sys_object_id`, confirm inventory identity independently, and match top-level host/port to the first path. These may represent LAN or approved VPN routes; the code does not provision them. Only transport failures try a second path; identity/authentication failures stop. A change of path clears the previous counter baseline to avoid cross-path rate artifacts. Legacy config remains unchanged. Public DST-NAT is rejected for explicitly configured v2c paths; use a secure private path or the opt-in v3 capability below. No service installation or device changes are authorized.


## Optional ERP configuration sync
For existing private v2c devices, use the same Oracle Collector permission panel and one-time key described in [OLT_SNMP_READONLY_COLLECTOR.md](OLT_SNMP_READONLY_COLLECTOR.md). Set local `oracle_sync:"test"` only after independently confirming sysName/sysObjectID. The collector pulls the exact authorized saved configuration per cycle and reports a read-only identity ACK. Explicit `collect` mode plus matching ERP approval and a private, persistent `oracle_spool_directory` (absolute path, owned by the service user, no group/other access) are necessary for managed live metrics. The existing collector drains the pending poll before measuring a new one; revocation, changed settings, unavailable storage or expired readings fail closed and retain unresolved data for review. Managed-only configurations do not need `SWITCH_COLLECTOR_TOKEN`; mixed/legacy ones still do. A transient SNMP transport timeout/unreachable error during previously approved managed collection pauses that poll without revoking approval; collection resumes only after a fresh approved configuration pull and successful identity check. Explicit test, authentication and identity failures retain failed ACK behavior. The switch rate baseline resets when the revision changes. No public v2c, service activation, or new collector is performed.


## Optional Switch SNMPv3 (same collector, no automatic activation)

Existing private v2c configurations remain supported. SNMPv3 requires explicit `snmp_version:"v3"`, independently verified `expected_sys_name` and `expected_sys_object_id`, and one or two explicit `access_paths` matching the configured primary host and port. The same session factory uses SHA1/AES authPriv only; verify support on the actual switch and use read-only device permissions. Local configurations use `user`, `auth_key_env` and `priv_key_env` (environment variable names, never passwords). A public IPv4 DST-NAT path additionally requires `source_restriction_confirmed:true` **only after** the operator independently verifies the source allowlist and exact UDP port. Never forward v2c publicly or downgrade v3 on failure.

For ERP Oracle sync, set the local version explicitly to v3 and match the independently verified public host and port. The configuration token, exact-revision test ACK, administrator approval and local test/collect modes still apply. The locally attested source restriction is not proof of firewall configuration. A public endpoint change fails closed until locally reverified; private paths retain identity verification. Existing receiver uses the same authenticated batch/ACK and FIFO tables for both versions. No new service, schema, collector token or automatic host/device activation is introduced. Real firmware compatibility, device readings and outage/recovery tests remain required.
