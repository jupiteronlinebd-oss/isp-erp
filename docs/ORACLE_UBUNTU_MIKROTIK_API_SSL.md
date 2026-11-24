# Oracle Ubuntu: optional MikroTik API-SSL alongside OLT SNMP

## Deployment decision
Run the existing **OLT read-only SNMP collector** on Oracle Ubuntu. A separate,
opt-in MikroTik RouterOS API-SSL connector may share this host **only if the
Oracle instance has authorized private routing to each MikroTik management IP**.
Do not expose TCP/8729 to the public Internet. This document is a deployment
plan, **not a running connector or proof of live PPPoE data**.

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

| Transport | Address and port | Required safeguards |
| --- | --- | --- |
| API | Protected private literal IP, default TCP 8728 or verified custom port | Explicit `private_route_confirmed: true`, dedicated read-only account, verified RouterBOARD serial; no TLS certificate. Never send plain API over public DST-NAT. |
| API-SSL | Private IP, or source-restricted public IPv4 DST-NAT, default TCP 8729 or verified custom port such as 2208 | `tls_verify: true`, approved CA file and IP SAN or independently verified optional `tls_server_name` matching a DNS SAN. Public path additionally requires `access_mode: "dst_nat"`, `source_restriction_confirmed: true` and an independently verified serial. |
| HTTPS Agent | Existing outbound HTTPS registration | Keep the existing agent, scripts, scheduler and keys. |

The confirmation fields are operator attestations, not proof of routing,
firewall configuration or device access. Do not set them until the actual path
and source restriction are verified. The public path is single-endpoint only;
private alternate paths retain the existing identity-pinned failover gate.
The default checked-in template remains disabled TLS and backward compatible.
No certificate verification is bypassed, no automatic TLS-to-plain downgrade
is allowed, and public plaintext API is rejected before credentials are read.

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

The MikroTik Oracle form now saves a separate encrypted test candidate against an **existing active linked inventory/telemetry router ID**. It does not overwrite the direct API endpoint, customer connections, agent token, or activate polling. Each stage requires a dedicated read-only username/password, independently verified RouterBOARD serial, IPv4 and any TCP port 1–65535. Plain API is only for protected private routing. API-SSL can use a protected private address or source-restricted public DST-NAT. No certificate bypass: a local trusted CA and matching certificate name/IP are necessary. A changed host or port creates a new revision and invalidates old ACKs.

One time, after operator approval and existing-host inventory review, enroll the already authorized Oracle host using the UI's disabled enrollment JSON. It contains the ERP HTTPS origin, router/telemetry IDs, identity pin and transport but **no endpoint IP, port, or credentials**. Independently review and set the permitted private CIDRs or public path policy, trusted CA and certificate DNS name, and enable only intended entries in a protected 0600 file. Use the existing NMS Oracle configuration key in the protected environment `JUPITER_ORACLE_CONFIG_TOKEN`. Do not rotate existing MikroTik tokens. No new service is created here.

The same existing probe supports `python3 scripts/mikrotik/oracle-api-ssl-probe.py --config /etc/jupiterbd/mikrotik-oracle-enrollment.json --sync-test`, or `--watch` for repeated test-candidate checks (30–3600 seconds). Do not run on production until approved. Once enrolled, ERP IP/port edits do not require editing the host JSON. The local identity, transport, CA and allowed private networks/public path policy still constrain all requests. Public ACL attestation must be verified again for the changed endpoint. The probe fetches only the exact authenticated candidate, performs identity and read-only resource verification, reports a sanitized revision-bound result, and stops polling that candidate once acknowledged. Browser status updates automatically. Neither a passed test nor this code implements periodic measurements, durable telemetry replay, active ERP ingestion, or live failover; those require separate review and acceptance. Existing disabled manual probe export remains available.
