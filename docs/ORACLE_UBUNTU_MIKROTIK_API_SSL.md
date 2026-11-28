# Oracle Ubuntu: central ERP setup and read-only MikroTik API tests

## Deployment decision
Keep the existing **OLT read-only SNMP collector** and receiver on Oracle Ubuntu.
The current central setup adds one independent ERP-controlled host service for
authorized MikroTik API/API-SSL connection tests. Plain API defaults to an independently verified protected private route.
An explicitly opted-in public plain API connection test is also supported with
Oracle-only source restriction, a dedicated read-only account and risk acknowledgment.
Public API-SSL requires verified TLS and an Oracle-only source restriction. A running host service or passed
connection test does not establish monitoring or ERP telemetry ingestion.

## One setup for the whole ERP

The MikroTik Server page provides **Download Oracle setup (one time)**. API
Test & Save automatically creates the existing global Oracle key only
when it is absent. The explicit administrator setup download can create that
same key for an empty installation. Existing keys are reused, never replaced.
The UI does not display the raw key; the private installer download carries the
recoverable key for the authorized host.

1. Download the global setup once through the ERP's HTTPS page and copy the
   downloaded file privately to the authorized Oracle Ubuntu host.
2. Run the file on Oracle:

   ```bash
   chmod 600 ./jupiterbd-oracle-host-install.sh
   sudo bash ./jupiterbd-oracle-host-install.sh
   ```

3. Check the bounded setup result and the ERP's actual host last-seen/version
   status. Each router's exact Test & Save result remains separate. Delete the
   downloaded file after successful setup because it can contain the host key.

Later linked routers, edited IPs/ports, credentials, transport, optional serial
pins and API-SSL certificate DNS names are managed in ERP. The host discovers
authorized candidates automatically; no per-router host JSON, unit, terminal
command or restart is needed. This initial capability is **`router-api-test`**.
It does not start SNMP/OLT/switch monitoring, periodic metrics, PPPoE controls or
an ingestion sender.

The installer needs Ubuntu's existing Python 3.10+ and systemd 247+. It does not
install packages. It creates only **`jupiterbd-oracle-host.service`**, distinct
from an existing `jupiterbd-oracle-runner.service`, and preserves receiver,
OLT/switch, agent and manual collector services. An existing conflicting manual
`--sync-test` process or unknown central unit is reported for explicit handover;
the installer never stops it automatically. Re-running the same managed setup
is idempotent, and changed managed configuration restarts only the central unit.

The root-owned files are `/etc/jupiterbd/oracle-host.json`,
`/etc/jupiterbd/oracle-host-installation.json` and the existing shared
`/etc/jupiterbd/mikrotik-oracle.env`, all mode 0600. A different key already in
that environment file blocks installation without overwriting it. For legacy
ERP records that hold only a key hash, the installer reuses the existing host
file; if it is missing, one hidden terminal prompt accepts the existing key.
It never prints, rotates or recreates a legacy key.

The one-time global network policy defaults to `10.0.0.0/8`, `172.16.0.0/12`,
`192.168.0.0/16` and `100.64.0.0/10`, plus source-restricted public **API-SSL**.
Administrators must verify the protected routes and each public source ACL when
authorizing candidates in ERP. The helper supports narrower private CIDRs and
disabling public API-SSL at bootstrap. Public plain API is disabled by default.
To authorize only read-only public plain API connection tests, choose the explicit
local policy option in the ERP Oracle setup card, download privately and run the
managed setup on the Oracle host once. It reuses the existing key and preserves
existing private CIDRs and public TLS policy. Every public plain API candidate
also requires the source restriction and unencrypted-traffic acknowledgments.
A source ACL limits reachability but does not encrypt traffic or protect against
on-path interception; prefer a protected tunnel or API-SSL. No collection,
periodic metrics or device write operations are enabled by this option.
TLS uses Ubuntu's `/etc/ssl/certs/ca-certificates.crt`; routers need a trusted
chain and matching IP SAN or the ERP-specified certificate DNS name. There is
no certificate bypass and no downgrade to plain API.

### Approved code updates without another host setup

The root-owned immutable launcher is under
`/opt/jupiterbd-oracle-host/bootstrap/<launcher-sha256>/`. The service uses
`DynamicUser=yes`, a read-only system, a private systemd credential for host
policy, and a mode-0700 state directory. The launcher's only permitted state
symlink is systemd's exact root-owned `/var/lib/jupiterbd-oracle-host` link to
`/var/lib/private/jupiterbd-oracle-host`; links inside stored bundles are rejected.

The launcher polls the fixed authenticated ERP manifest and bundle endpoints on
the configured HTTPS origin. The server serves only the controller/probe source
map shipped with the approved ERP build. Device settings cannot supply source
code, commands, entrypoints or URLs. Bundles have a version derived from their
ordered SHA-256 file hashes; the launcher checks schema, bounded safe flat
Python filenames, each hash, total size, compilation and the two fixed offline
self-tests. It stages an update in unprivileged state, runs a complete cycle,
and atomically adopts it only after success. A failed update retains or restores
the previous working version. ERP/network unavailability is a healthy retry
state, so an outage alone does not cause code rollback.

Approved future capability files can be added to that fixed server source map
without repeating privileged setup. This is trust in approved ERP code delivered
over verified HTTPS, not permission for arbitrary device configuration to run
commands. The pinned launcher and systemd unit are not remotely rewritten.
The current controller runs one approved code version per cycle, checks at most
1,000 authorized routers within 21 bounded manifest pages, and retries on the
next 60-second cycle. Filtered empty pages can advance; stale manifest revisions
never cause a socket connection or ACK against a newer candidate. Finished
receipts are counted without testing or acknowledging them again.

Offline verification:

```bash
python3 scripts/mikrotik/oracle-api-ssl-probe.py --self-test
python3 scripts/mikrotik/oracle-host-controller.py --self-test
python3 scripts/test-oracle-host.py
node scripts/test-oracle-host-installer.mjs
```

The Node check uses the repository's existing TypeScript development dependency.
The Python checks use only the standard library and mock filesystems/systemd;
they do not activate services or contact devices. The following sections retain
the advanced manual probe/measurement contracts separately from central setup.

## Preserve the existing production integration
- Do **not** replace or disable the working JOS-R5 HTTPS push telemetry script,
  existing 30-second scheduler, existing token, /api/network-ingest,
  /api/mikrotik/agent or PPPoE agent command/ACK routes.
- Do not assume the API-SSL inventory router ID equals the telemetry router ID.
  Confirm the explicit mapping and branch/POP scope before reading or acting.
- Do not add database migrations, change billing, or rotate any credentials.
- Keep API-SSL polling **read-only by default**. PPPoE enable/disable,
  disconnect, password changes, and any other mutations must use the existing
  permissioned desired-state queue and audited command/ACK flow, not a new
  parallel direct-write path.

## Oracle Ubuntu prerequisites
1. Verify a **private** route/VPN from Oracle Ubuntu to the MikroTik management
   address; test TCP 8729 without opening it globally. CGNAT cannot be bypassed
   merely by placing the collector on Oracle Cloud.
2. Verify RouterOS API-SSL is already enabled on the router, using a valid TLS
   certificate and a dedicated least-privilege account. Prefer certificate
   verification; never disable TLS verification in production.
3. Keep credentials outside GitHub and out of command lines, process listings,
   logs, and the OLT collector JSON. Store each router's secrets in protected
   service environment or an approved secrets manager.
4. Permit only required Oracle egress: authorized router management addresses
   TCP/8729 and ERP HTTPS TCP/443. Restrict router-side API-SSL sources to the
   approved private connector address.
5. Confirm the existing ERP router inventory and telemetry registration
   association. A router may be active on HTTPS push while API-SSL is
   unreachable; report these states separately.

## Read-only monitoring contract (future connector)
- Router: identity, uptime, CPU/memory, interface traffic counters, link
  status, PPPoE active session username/remote address/uptime.
- Poll intervals and bounded request concurrency must be configurable; avoid
  full-table bursts on routers with many PPPoE sessions.
- Never log PPPoE passwords, API credentials, raw auth tokens, or customer NID.
- Normalize device time and attach source timestamps; show stale data as stale,
  not offline. Ensure scoped, authenticated HTTPS ingestion with replay
  protection, rate limits, and stable router identity.
- Before adding a new endpoint, reuse existing permissioned telemetry and
  ingestion APIs wherever their schemas actually support the data. Do not
  invent an ingestion route or assume an unauthenticated endpoint is safe.
- Never count an API-SSL poll as proof that the existing HTTPS agent is online.

## Activation gates
- [ ] Oracle-to-router private connectivity and certificate verified
- [ ] Dedicated read-only RouterOS account approved
- [ ] Existing ERP router mapping and Branch/POP scope verified
- [ ] Ingest schema and authentication reviewed in current repository
- [ ] No duplicate collector/telemetry records on repeated polls
- [ ] Failed router API-SSL polling cannot interrupt OLT SNMP collector
- [ ] Existing JOS-R5 push, ping, bandwidth and PPPoE agent remain functional
- [ ] Only then enable a separately supervised connector service

**Important:** The existing `scripts/systemd/jupiterbd-olt-collector.service`
starts only the OLT SNMP reader. It does not open MikroTik API-SSL or deploy
an unreviewed PPPoE control service.

## Offline optional-configuration check

The repository includes a disabled, credential-free template at
`scripts/mikrotik/oracle-api-ssl.optional.example.json` and a no-network
preflight check:

```bash
python3 scripts/test-oracle-mikrotik-api-config.py
```

This validates safe template defaults only. It does not establish an API-SSL
session, authenticate a router, install a collector, or activate monitoring.
A production connector must be implemented and reviewed separately; do not
treat the optional JSON template as a working service.

## One-shot read-only host probe

The host-side `scripts/mikrotik/oracle-api-ssl-probe.py` now implements bounded, TLS-verified RouterOS API-SSL authentication and fixed read-only health, active PPPoE count and interface counter record checks. It can optionally request three router-originated pings to 1.1.1.1. This is readiness evidence, not a periodic collector or an ERP ingest sender. No existing router agent or configuration is changed.

Run offline: `python3 scripts/mikrotik/oracle-api-ssl-probe.py --self-test`.

Only on the authorized Oracle host after confirming private routing, trusted CA with matching IP SAN, least-privilege credentials and explicit router ID mappings, create a mode-0600 private config based on the existing disabled example. Enable only intended routers and supply the referenced protected service environment variables. Run `python3 scripts/mikrotik/oracle-api-ssl-probe.py --config /etc/jupiterbd/mikrotik-api-ssl.json --probe` (optional `--ping`). Output is aggregate counts and ERP mapping IDs, never credentials, customer identifiers or IP addresses. Do not claim continuous monitoring, measured traffic rates, source deduplication, or production ingest based on this probe. Keep existing OLT/Switch collectors and HTTPS agent paths independent. Real device and ERP ingestion validation are still required.

## ERP exact-ID API-SSL connection editor
The existing MikroTik Server Edit action now also offers a separate API-SSL Test & Save form. It does not use endpoint-based upsert. A changed endpoint needs explicit credentials and a matching RouterBOARD serial verified by authenticated read-only API calls to old and new endpoints. If the old endpoint cannot verify its identity, no move is saved; retain the working outbound agent and arrange a separately verified recovery. A same-endpoint credential edit requires a successful TLS API resource test. The conditional update and audit preserve the Router ID, branch/POP, existing agent keys and all customer mappings. No Oracle private API-SSL configuration fetch or service activation is performed by this editor.

## Optional measured readiness (no ingest)

The same one-shot probe accepts `--measure` only with an explicitly enabled private API-SSL configuration and all three read flags. Set `expected_routerboard_serial` and `bandwidth_interface` for every enabled router to independently verified values (the disabled example intentionally leaves both null). The authenticated probe checks RouterBOARD serial before collecting any metrics, requests only PPPoE active sessions (not other PPP services), reads aggregate CPU and memory, and samples one exact named running interface twice at a three-second interval. It returns estimated RX/TX bits per second based on actual elapsed monotonic time; rejects counter resets, identity changes, unexpected service/duplicate IDs, missing fields and slow samples. No serial, interface name, user or customer identifiers are printed. With explicit `--measure --ping`, the same fixed three-packet unicast probe additionally reports received count, loss percentage, and minimum/average/maximum RTT in microseconds. It requires all three sequential reply/timeout rows, checks target and cumulative counts when provided, and accepts explicit s/ms/us or bounded legacy clock durations. All-timeout observations have null RTT; missing rows, ambiguous durations, unknown statuses or inconsistent counts fail closed rather than fabricating loss. The default non-measure probe retains its previous reply-count behavior. These are offline-tested parsing rules, not verified RouterOS firmware compatibility or ERP ping history. See MikroTik [Ping](https://help.mikrotik.com/docs/spaces/ROS/pages/8323183/Ping) and [REST API response examples](https://help.mikrotik.com/docs/spaces/ROS/pages/47579162/REST%20API) for related documented fields; actual binary API responses still require authorized validation. Unsupported RouterOS firmware/virtual-router identity or missing interface counters fail closed. The default probe behavior is unchanged.

Use only after the same private-route, TLS and least-privilege prerequisites above, with explicit operator approval for a real probe. Offline regression fixtures cover valid metrics, wrong router, non-PPPoE rows, duplicate IDs, missing/mismatched interfaces, counter reset and sample timing. This is not a running periodic collector or a data-ingest path. Do not replace or mix these readings with existing router agent telemetry; real device compatibility and a scoped ingestion contract remain unverified.

## Optional private API-SSL path failover (one-shot readiness only)

With explicit `--measure`, an enabled router may additionally list one independently verified private literal IP in `alternate_management_hosts`. The default disabled template leaves this empty. Both paths must refer to the same inventory/telemetry mapping and RouterBOARD serial, use port 8729, and have certificates trusted by the configured CA with matching IP SANs. No public endpoint, additional credentials or new collector is enabled. A recognized TCP connect refusal/timeout/unreachable error **before TLS and authentication** can try the alternate once. TLS, authentication, identity, metric and post-connect failures stop without fallback; the next authorized invocation starts with the primary again. On success with explicit alternate configuration the probe reports only the zero-based selected path index (not its IP). Offline fixtures cover alternate validation and fail-closed selection; this is not live failover, automatic service failover, an outage spool or an ERP ingestion contract. Verify each authorized route and device identity independently before enabling either path.


## Three registration / monitoring transport choices

The existing MikroTik Server page offers native **API**, **API-SSL**, and
**HTTPS Agent** without replacing existing records or changing the separate
PPPoE control/failover modes. Direct API-SSL and the existing HTTPS/CGNAT setup
retain their original behavior. For Oracle-based reads, choose a linked router
and download a **disabled** configuration (not a saved connection). The same
existing one-shot probe supports the following operator-approved paths:

The table describes the disabled manual probe export. The ERP-driven Test & Save flow below permits an optional serial for connection testing.

| Transport | Address and port | Required safeguards |
| --- | --- | --- |
| API | Protected private literal IP, default TCP 8728 or verified custom port | Explicit `private_route_confirmed: true`, dedicated read-only account, verified RouterBOARD serial; no TLS certificate. This legacy/manual monitoring configuration does not authorize public plain API; the separately opted-in ERP connection-test flow is described below. |
| API-SSL | Private IP, or source-restricted public IPv4 DST-NAT, default TCP 8729 or verified custom port such as 2208 | `tls_verify: true`, approved CA file and IP SAN or independently verified optional `tls_server_name` matching a DNS SAN. Public path additionally requires `access_mode: "dst_nat"`, `source_restriction_confirmed: true` and an independently verified serial. |
| HTTPS Agent | Existing outbound HTTPS registration | Keep the existing agent, scripts, scheduler and keys. |

The confirmation fields are operator attestations, not proof of routing,
firewall configuration or device access. Do not set them until the actual path
and source restriction are verified. The public path is single-endpoint only;
private alternate paths retain the existing identity-pinned failover gate.
The default checked-in template remains disabled TLS and backward compatible.
No certificate verification is bypassed, no automatic TLS-to-plain downgrade
is allowed, and public plaintext API outside the separately authorized test-only flow is rejected before credentials are read.

On the authorized Oracle host, review the disabled JSON, set permissions 0600,
provide credentials through the referenced protected environment variables
(not in GitHub, command arguments or JSON), and set enabled flags only after
explicit approval. Run the existing probe with `--config ... --probe --measure`
for aggregate identity-pinned measurements (optional `--ping`). A passing
probe proves only the specific read-only connection/measurement, not automatic
ERP synchronization or a running service. This change does not install, start
or configure anything on Oracle or RouterOS. Authenticated ingestion, fresh
ACK, service approval and live tests remain separate prerequisites.


## ERP-driven Oracle Test & Save (staged, read-only)

The MikroTik Oracle form now saves a separate encrypted test candidate against an **existing active linked inventory/telemetry router ID**. It does not overwrite the direct API endpoint, customer connections, agent token, or activate polling. Each stage requires a dedicated read-only username/password, IPv4 and any TCP port 1–65535. **RouterBOARD serial is optional for this connection test.** When supplied, it must be valid and match the router before the test can pass. When omitted, the probe verifies API login and read-only system resources without requesting RouterBOARD identity; the browser reports that the serial was not checked. This also supports routers without a RouterBOARD serial. Plain API can use a verified protected private route or, only with the explicit local policy opt-in and per-candidate source restriction and plaintext-risk acknowledgments, a public IPv4 connection test. API-SSL can use a protected private address or source-restricted public DST-NAT. No certificate bypass: a local trusted CA and matching certificate name/IP are necessary. A changed host, port or optional serial creates a new revision and invalidates old ACKs.

Use the global setup above for routine ERP-driven tests. The central controller
discovers a manifest, fetches the exact ID grant, verifies matching revision,
mapping and metadata, and applies the local global network policy. It passes
the authenticated grant to the existing `sync_test_once` implementation, keeping
API credentials in memory and reporting only a sanitized revision-bound result.
Blank or omitted serials normalize to `null`; a provided pin must verify before
passing. A passed unpinned test verifies API login/resources, not physical
RouterBOARD identity. Browser status updates automatically.

Advanced/manual enrollment remains available separately. A protected, explicitly
enabled enrollment JSON pins individual router/telemetry mappings, optional
serials, transport, CA, private CIDRs and public-path policy. The existing command
is `python3 scripts/mikrotik/oracle-api-ssl-probe.py --config /etc/jupiterbd/mikrotik-oracle-enrollment.json --sync-test`;
add `--watch` for repeated checks at its configured 30–3600 second interval.
Do not run it alongside the central service for the same candidates. The manual
flow still requires local and server optional serials to match exactly, including
both being absent. Disabled manual exports, standalone measurements and failover
retain their stricter identity requirements. Test & Save itself remains
one-shot, not evidence of monitoring or failover.

The existing central controller has an optional read-only measurement path.
It is disabled unless the protected host policy explicitly allows
`allow_router_collection: true` and ERP has separately authorized the exact
protected test revision, linked NMS device and bandwidth interface. Do not
edit or restart a production service before the release and activation gates.
Each poll revalidates the router serial and protected path, reads only existing
health/aggregate PPPoE/interface counters and optionally the fixed ping target,
and sends an exact device-scoped receipt request. The current RouterOS scripts
and PPPoE control path are unchanged. The same systemd-managed state directory
keeps one private pending observation per router, with no credentials; retries
preserve its original bytes and timestamp. A changed grant, expired observation,
or terminal rejection retains the pending file for explicit review, not
automatic deletion or replay under a new revision. Longer outages, live
activation, graph/readback and physical failover remain separate release gates.
