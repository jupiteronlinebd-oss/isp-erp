# Collector and Network workspace

This change keeps existing network routes and device records while grouping navigation into five Network workspaces: Graphs, Ping, Monitoring, FTTH GIS Map, and All Devices. Collector and Vendor MIB are the network engine entries in Settings. Saved menu identities, ancestor permissions and hidden destinations still apply.

## Installation identity and enrollment

The Collector selector uses the authenticated installation identity. In an isolated installation, “All authorized ISPs” means that installation alone. A query parameter cannot grant access to another ISP. The current ERP does not have a federated collector control plane; a central tenant registry, by itself, would not authorize access to another installation's device credentials.

New installation settings inherit polling enabled, no assigned primary or backup, failover disabled, and a 180-second offline threshold. The authenticated first-installation transaction persists these defaults once; it preserves any preseeded explicit OFF policy. These defaults do not create a VPS, activate a pending ISP license, or enroll a node. Node enrollment still requires the installation Super Admin, an active POP and a fresh passkey assertion. An installed node's public pairing identifier binds its existing private credential without exposing that credential.

`401` from `/api/collector/node` is an authentication failure. Check enrollment and revocation before restarting services. Never replace this check with anonymous acceptance or insert a node directly into the production registry to bypass enrollment. After enrollment, require a fresh authenticated heartbeat and capability report before offering host operations. A queued action is separate from its passed or failed acknowledgement.

## Polling switches

The installation master switch and each device switch are stored separately from the existing feature settings. Pausing collection preserves the saved Discovery, Ping, Graph and Monitoring preferences and credentials. Resuming restores those preferences. Mutations use the previous saved value as a concurrency check and write an audit entry. Invalid stored policy fails closed.

The effective policy applies to router collection, generic agent configuration and telemetry, Oracle credential/configuration pulls, managed read claims and the frozen adapter's PPPoE count observations. The independent management heartbeat, typed command acknowledgements, terminal test receipts and explicitly requested manual backup path remain usable during a pause. Frozen RouterOS script templates are unchanged.

An identical display name is not proof of a duplicate registration. Telemetry registrations for different router identities remain separately controlled and display their router identity. Repeated evidence for the same verified control identity is shown once.

## Primary and backup read polling

An operator can select an enrolled primary and backup with the read capability in the same POP. The primary is preferred while healthy; an offline primary or stopped polling service yields to an eligible backup. Recovery returns reads to the primary. This applies to approved, read-only inspector SNMP tasks within that POP. It does not replay PPPoE commands, transfer vault ownership or claim full vendor telemetry failover.

The final claim and acknowledgement check tenant, node credential, POP, capability, heartbeat freshness, device revision, registration generation and saved policy. An unresolved lease must expire before another node receives the read. A recovered primary invalidates stale backup results. The node reuses the existing fixed-scalar observer and device identity checks, including the explicit Public DST NAT SNMPv3 policy. Legacy reads outside the managed POP continue using their original path.

Participating nodes need the updated management bundle and local network policy. Normal management polling remains at 20 seconds; bounded SNMP reads use a separate background loop. Authentication and overload errors back off without rotating or replacing credentials. Installing a new Worker does not by itself upgrade an already installed node executable.

## Batch telemetry

`POST /api/nms/ingest` continues to accept the existing single-event JSON envelope. It also accepts `{"events":[event1,event2]}` with 1–16 event objects, the same 1 MiB request limit, and the same active bearer-token and device-assignment checks. A batch shares the single-event observation budget: at most 120 metrics, 256 interfaces and 512 ONUs in total across its events. Over-budget batches are rejected before any event writes; send smaller batches instead.

Each event retains its own atomic storage receipt, payload hash and replay ownership. The response contains `results` with an input index, HTTP status and event result. All accepted events produce HTTP 200; partial results produce HTTP 207. A sender may discard only events with a successful matching receipt. Failed, paused or uncommitted events must remain available for retry. An accepted duplicate receipt can still be retrieved while collection is paused. A receipt does not certify downstream alert delivery or a separate backup.

Existing RouterOS scripts and their ingest/ACK formats are unchanged. Existing direct PPPoE transports dispatch immediately when available; the outbound-agent fallback still requires its next poll and acknowledgement. Queue acceptance must not be presented as a zero-latency applied command.

## Backup, alerts and retention

Collector embeds the existing authorized network backup controls and history. All Devices uses the same capture request endpoint. Router export uses the existing enrolled router export path; OLT/Switch capture uses its configured vendor profile and collector adapter or explicit upload. Completed encrypted R2 receipts are separate from requested captures.

A bound `BACKUPS` bucket alone does not establish working automatic backups. The feature, encryption secret, storage budget, vendor profile, actual capture adapter and isolated recovery evidence must all be checked. Existing automatic schedule and restore certification gates remain in force. No customer, billing, audit or backup data is deleted by this navigation change.

The additive `2026-12-02-collector-automation.sql` migration introduces opt-in device schedules and collector-host alert state. It seeds no schedules or enabled policies. Automatic device captures require a previous successful encrypted capture through the eligible current transport/profile. The five-minute scheduler handles at most four due schedules per tick, with intervals from one hour to one week. A deterministic request identifier and durable claim prevent replay; an interrupted or uncertain request requires review. Current actor authorization, device scope, schedule revision and collection pause apply at execution. Existing ERP-wide backup schedule and restore-certification locks are separate and remain unchanged.

Collector-host offline alerts are distinct from device-down alerts. Only enabled, enrolled hosts with an actual previous heartbeat can trigger them. An operator explicitly selects existing configured Telegram/WhatsApp-compatible webhook or generic relay destinations. The five-minute scheduler records outage/recovery transitions, and the host delivery lane is tenant-scoped with a durable attempt record. A webhook acceptance does not prove that a recipient read the notification. An ambiguous HTTP outcome is not automatically retried.

Offline device alert configuration and delivery history continue to use the existing NMS service. Local log retention reuses the existing archive policy and shows requested versus applied collector revisions. BTRC and DIS links retain their existing export permissions.

## Release verification

Before deployment, run the repository typecheck and build plus the Collector host/node, navigation, NMS ingest/configuration, automation, network backup, first-installation and SNMP compatibility suites. The browser fixture in `scripts/test-collector-workspace-browser.mjs` exercises the real UI with synthetic API responses; it is not live host evidence. `COLLECTOR_PREVIEW_ONLY=1 COLLECTOR_PREVIEW_PORT=4175` serves that preview without executing host or device commands.

Apply the additive automation migration through the authorized release process before enabling automation. The installed Oracle publisher's reviewed migration set is intentionally fixed; a new SQL filename is not automatically approved or applied by that installed supervisor. Preserve its encrypted backup, isolated restore, exact-artifact and schema verification gates when preparing this release.

Live acceptance requires the exact deployed release, enrolled Oracle heartbeat, acknowledged service controls, real SNMPv2c/private and SNMPv3 Public DST NAT identity checks, a verified encrypted backup and isolated recovery result. Keep incomplete checks explicit. Smart NOC and Client/Billing PRs remain outside this release.
