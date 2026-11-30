# JupiterBD collector failover and BTRC log replication — implementation blueprint

Status: DESIGN ONLY. No production change authorized by this document.
Tracking: #524. Rules: [AI_RULES.md](../AI_RULES.md).

## Goals and limits
Provide continuous replication to multiple destinations with automated failover. A cloud receiver **cannot** independently query a private OLT/ONU if the sole LAN collector is down. A second LAN collector (or secure routed VPN collector) is mandatory for that failure mode. WAN failure requires a persistent LAN queue; no end-to-end zero-loss guarantee is possible if all capture nodes fail or the queue fills.

## Existing-system constraints
- Preserve the Cloudflare Workers/Pages + D1 ERP and all existing API URLs, webhook signatures, credentials, customer and billing records, RBAC, and 2 core MikroTik scripts.
- Keep existing D1 FIFO triggers and 400 MB storage guard; do not store raw long-term IPDR data in D1.
- Read-only SNMP v2c, no SET operations.
- Introduce versioned modules and additive schema changes only after tests and review.
- Do not expose SNMP, router management, or Oracle collector ports to the public Internet.

## Verified source inventory

Snapshot checked against current `main` commit `667297c703a987c2764f17bb59c3e38c589396ab` on 2026-11-22. This is a source-tree inventory only; no Cloudflare D1, R2, Oracle host, or router was queried.

| Tracked source | What it establishes | Boundary / missing evidence |
|---|---|---|
| `migrations/0027_cloudflare_network_ingest.sql` and `migrations/0039_mikrotik_live_telemetry.sql` | Existing authenticated network-ingest tables and Router telemetry, ping-sample, and link-state tables. | These are existing ERP telemetry paths; they are not the proposed append-only LAN spool or dual-destination BTRC archive. |
| `migrations/0048_client_usage_btrc_accounting.sql`, `migrations/0054_btrc_monthly_dis_snapshots.sql`, and `migrations/0056_btrc_upstream_reports.sql` | Existing PPPoE session/usage, flow/NAT mapping, monthly DIS snapshot, and upstream-report schemas. | The source inventory does not prove production schema parity, BTRC reporting completeness, or current retention compliance. |
| `app/routes/api.nms.ingest.tsx` and `workers/lib/nms-alerts.ts` | Current NMS ingestion writes `nms_ingest_events`, `nms_metric_samples`, discovered interfaces, ONU snapshots, and alert state in D1. | A repository-wide search of tracked SQL found no `CREATE TABLE` migration for the `nms_*` tables used by these paths. This is a tracked-source schema gap, not evidence that those tables are absent from live D1. Reconcile the migration history with a read-only production schema inventory before any deployment or migration. |
| `app/routes/api.btrc-ha-config.tsx` | Saves audited receiver metadata as `draft_only`; responses explicitly say receivers and R2 are unverified and the configuration is not activated. | Saving this draft does not provision a host/VPN, change router logging, configure credentials, or establish replication. |
| `wrangler.jsonc` | Current R2 bindings are customer documents, ERP backups, and mobile downloads. | There is no dedicated BTRC archive bucket binding in the current Worker config. The BTRC backup scripts use a separate host-side S3-compatible upload path. |
| `tools/oracle-receiver/` and `.github/workflows/oracle-receiver-deploy.yml` | A manual, environment-gated code-only deployment path and a small SQLite JSON receiver exist. Compose publishes its health/ingest port on host loopback (`127.0.0.1:18080`). | This receiver is not the proposed BTRC syslog listener or a complete signed, sequenced, replay-protected replication protocol. No remote reachability, Oracle deployment, dual-destination ingest, or durable cross-destination ACK/reconciliation was verified. |
| `tools/btrc-ha/`, `docs/BTRC_HA_LOG_CAPTURE.md`, and `.github/workflows/oracle-runner-smoke.yml` | Read-only preflight, dry-run-first host scripts, encrypted R2 archive/restore tooling, and a manual Oracle-runner health workflow are staged. The smoke workflow expects `self-hosted,Linux,ARM64,oracle-dnsb-log` and checks the local receiver health endpoint. | The BTRC guide says no host/router/Cloudflare configuration was changed. A workflow file is not evidence that the runner is online or that the receiver, WireGuard, RouterOS destinations, R2 bucket, or restore path works. The runner isolation guide separately says its setup is not installed and recommends a separate VM; reconcile this documented boundary before running untrusted repository jobs on a production receiver host. |

### Inventory decision

Milestone 1 is partially complete at source level: the existing endpoints, tracked telemetry/report schemas, R2 bindings, and staged Oracle/BTRC scripts are identified above. Production D1 schema parity, actual host/runner state, event volume, retention capacity, and local/Oracle/R2 connectivity remain unverified. Do not start failover or make a zero-loss claim until those evidence gaps and the runner-isolation conflict are resolved.

## Components
1. **Primary LAN collector**: gathers OLT/ONU SNMP and permitted router metrics, writes an append-only local queue before acknowledging capture.
2. **Secondary LAN collector**: independent host/network path, coordinates source ownership to avoid double polling and covers primary host failure.
3. **Router-side sender**: where compatible, sends outbound signed HTTPS to preconfigured endpoints with durable retry or independently persisted queue. Preserve working RouterOS scripts until isolated staging tests prove compatibility.
4. **Cloudflare Worker ingestion**: validates source auth and replay window, accepts bounded batches, stores durable raw-log batches in R2, and writes only summaries/status to D1.
5. **Oracle receiver**: independently deployed Ubuntu ARM64 service with authenticated TLS ingress, append-only durable queue, storage quotas, rotation and integrity checks.
6. **Reconciler**: compares per-source sequence ranges, ACKs, and checksums; retries missing ranges; alerts on irrecoverable gaps.

## Data contract (proposal)
Envelope fields: schema_version, tenant_id, branch_id, pop_id, source_id, source_kind, event_id (stable), source_sequence (monotonic per source), observed_at_utc, collected_at_utc, event_type, payload_hash, payload.
Batch fields: batch_id, first_sequence, last_sequence, batch_checksum, signature, sent_at_utc.
ACK: destination, batch_id, durable_through_sequence, received_at_utc. An HTTP 200 alone is **not** proof of durability; ACK only after durable commit.
Deduplication key: (tenant_id, source_id, event_id). Detect out-of-order and gaps using source_sequence. Preserve event provenance and do not rewrite historical timestamps.

## Normal operation
- Capture and fsync locally; send to Cloudflare and Oracle asynchronously with independent ACK checkpoints.
- Maintain at least two independently stored copies for important records, with explicit retention policy.
- Cloudflare ERP reads compact status and reports, not raw full-fidelity IPDR streams.

## Failure matrix
| Failure | Expected behavior | Limitation |
|---|---|---|
| Primary LAN collector | Secondary LAN collector continues private OLT polling | Requires second working LAN host |
| Cloudflare unavailable | Oracle receiver accepts independently signed HTTPS batches | Sender must be able to reach Oracle |
| Oracle unavailable | Cloudflare R2 receives batches; Oracle backlog retained locally | Backlog limited by queue capacity |
| WAN unavailable | LAN queue persists until connectivity resumes | Capture requires powered LAN host and available storage |
| Cloudflare + Oracle unavailable | Retain and retry LAN backlog | No guarantee beyond queue capacity |
| Duplicated/out-of-order delivery | Idempotent ingest and sequence reconciliation | Must verify in integration tests |

## Security
Outbound-only private-network connections where feasible; TLS, per-source rotating HMAC credentials, request timestamp/nonce, replay protection, short-lived credentials, encryption at rest, least-privilege R2/Oracle IAM, restricted administration, auditable access to IPDR records, and secure retention/deletion. No secret values in git.

## Rollout gates
1. Inventory current BTRC and telemetry modules and data volumes.
2. Estimate events/sec, bytes/event, compression, daily storage and 3-year retention. Do not assume Oracle Always Free storage can retain 3 years of ~20k-client raw IPDR.
3. Implement protocol/queue library with unit tests (idempotency, restart, gaps, full disk).
4. Stage Oracle receiver without opening production endpoints.
5. Stage Cloudflare R2 replication and reconcile, without modifying current live routes.
6. Deploy two LAN collectors and exercise OLT failure handoff.
7. Run outage, restore, data-integrity, security and rollback tests.
8. Only after explicit release approval, stage production rollout and monitor ACK/gap dashboards.

## Operational acceptance
Document actual RPO/RTO and measured retention capacity; alert on ACK age, per-destination lag, missing sequence ranges, queue fill percentage, disk health, source silence, authentication failures, and restore test failures. Validate BTRC reporting requirements with applicable regulatory/legal counsel before asserting compliance.

## Oracle → ERP connectivity gate

Use the existing **Verify Oracle receiver SSH (read only)** manual workflow on reviewed `main`. Its Oracle-to-ERP probe performs a single TLS-verified, unauthenticated GET of the existing `https://erp.jupiterbd.net/api/dashboard` endpoint. It neither follows redirects nor reads response bodies, credentials or customer data. A 401 with the existing release SHA header establishes HTTPS reachability and the expected unauthenticated access guard; compare the observed SHA to the production deployment log. It does **not** establish an authenticated collector session or prove event delivery. Retain the existing source-specific ERP ingestion endpoints and approved credentials. Before enabling a producer, verify actual source/router mapping, private routing, bounded data format, least-privilege credentials, durable ACK/retry, and explicit activation approval. Do not install duplicate collectors or send synthetic events into live ERP data for this gate.

## Four-slot collector draft (owner request, 28 Nov)
The existing /api/dnsb-collectors and DNSB settings editor share the same settings record. Four fixed slot IDs, editable unique priorities, managed/external types and protocol/host/port fields are draft-only. Legacy drafts project into slot 1 without activation. Saving requires the provisioned tenant identity; an exact previous-record compare-and-set prevents stale or legacy writers overwriting the new revision. A dedicated DNSB_COLLECTOR_VAULT_KEY (32-byte hex secret) must be provisioned separately before storing real credentials. HKDF uses the existing backup-crypto primitive, with a separate domain and tenant/slot/endpoint/username context; no plaintext or ciphertext is returned in the slot projection or audit. Changing the endpoint drops the old credential reference. The Master Admin registry must not store these values. The policy planner accepts only trusted current-revision fresh health receipts. No runtime adapter is yet connected to it: no actual connection test, transfer, activation, or durable multi-destination ACK is represented by this draft. The existing normalized spool, source mapping and scoped BTRC projection remain canonical. For actual adapters require approved per-device source and endpoint mapping, TLS/verified private route, bounded read-only database queries and authenticated, durable per-destination receipts. Never treat Syslog UDP/TCP transmission as storage proof; don't push NID, names or phone numbers to external log destinations. Resolve authorized subscriber identity in ERP from verified router/session/NAT/time evidence only. Keep existing FIFO and R2 backup behavior; no Google Drive integration.

### Downtime and recovery alert planning
The same four-slot policy now carries an opt-in channel selection (WhatsApp, SMS, email, Android push, dashboard, Telegram and custom webhook), heartbeat/log-silence windows and cooldown. The existing NMS alert module computes per-slot, per-condition transitions, including 90% disk critical, verified heartbeat outage and expected-log silence. It never treats missing metrics as recovery, sends a recovery transition immediately when confirmed, and produces deterministic per-channel intent IDs. This is a pure planner, not live provider delivery. Before activation, atomically persist state and per-channel delivery receipts, wire verified host observations and the existing tenant notification providers, authorize destinations and Android registrations, test real delivery and dashboard scope, and preserve existing 80% storage governance. No provider credentials or customer identifiers are sent in alert intents. No new notification service or Google Drive integration.

### Verified subscriber report scope
The existing Cloud IP Log report, CSV, XLSX and print routes now share a customer ID filter in addition to PPPoE user and IP/port/time. Filtering requires both the event's persisted customer association and matching historical session association; a current username, NAT tuple alone, unverified exporter identity, or a different router cannot establish it. The report additionally checks customer-view permission and current authorized customer scope before using that filter, including export. The existing 11-column statutory export format is unchanged. Name/mobile lookup and exact NID resolution must reuse the authorized customer search/profile flow rather than accepting external identity claims or decrypting the tenant customer table; those integrations are still pending.
