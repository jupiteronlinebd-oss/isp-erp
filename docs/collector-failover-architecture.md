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

## Owner-approved storage separation (2026-12-07; isolated preparation)

See #524 [owner-approved amendment](https://github.com/jupiteronlinebd-oss/isp-erp/issues/524#issuecomment-7468775124).
Business D1 retains lifetime client, connection, finance and audit history; existing Oracle hosts retain live telemetry and durable spool; private R2 Standard is the historical operational telemetry destination. BTRC is separate. This does not authorize a new bucket, live archive transfer, new service, retention change or production migration.

The existing Oracle receiver now contains an **offline-only router ping archive preparation helper**, not an activated pipeline. It accepts explicitly scoped rows from an independently authorized, immutable source snapshot of `network_router_ping_samples` (0039 migration). It rejects mixed router, target or UTC-hour partitions, missing/extra schema fields, duplicate IDs/events and ambiguous source timezone. It preserves the original row values, including timestamps, nulls, measured zeros and identifiers. The sorted JSONL with a scope header is content-addressed and gzip-compressed, with row count, range, raw and stored SHA-256/size. One chunk is limited to 512 rows and 4 MiB uncompressed; object names partition by trusted tenant, source database, router, target and hour. Raw hash defines the key; stored-byte hash verifies actual readback. Retain the exact prepared bytes for retries, including across compressor upgrades; never overwrite a conflicting object or acknowledge solely from object metadata.

The helper does not authenticate a source, prove range completeness, upload to R2, query production, advance a durable cursor, change `/ingest`, or delete any row. Do not supply tenant/source identities from the legacy generic receiver event. Next gate is authorized snapshot extraction with independently verified tenant/device mapping, reconciliation of real live schema and timestamp conventions, stable pagination and complete per-partition manifests, private R2 conditional create/readback and durable receipts using the existing Oracle spool. Add custom ping, bandwidth and other approved raw operational sources separately; never move customer sessions/usage or regulatory logs as if they were disposable graph samples. Historical read adapters and graph/export parity, R2 allowance/cost evidence, restore, rollback, and separately approved cutover remain required. No claim that D1 allocation has shrunk.

Offline read/restore preparation reuses the same canonical producer and requires an independently authorized tenant/source database/router/target/UTC-hour scope plus a trusted manifest. It checks downloaded stored length/hash, bounds decompression to the declared size (maximum 4 MiB), checks raw hash, validates header and every record, and reconciles canonical object key, count and ID range. Different gzip representations are accepted only against their own trusted stored-byte manifest. A successful result is a verified batch of original rows, not a database restore, complete interval reconciliation, durable R2 receipt, or permission to delete source rows. The helper is deliberately not exposed through the generic receiver endpoint.

Offline snapshot extraction now reads a single explicitly authorized router ID window `(after_id, through_id]` from an independently supplied immutable SQLite copy and caller-owned query-only read transaction. The fixed table/schema and integer primary key are checked; the query includes all target keys for that router and rejects rather than silently filtering malformed timestamps or unsupported targets. A window with over 512 rows must be split, not truncated. Global ID gaps and other routers' rows do not imply missing telemetry. Rows are partitioned by actual UTC hour and target using the existing archive producer; the returned trusted coverage manifest lists exactly the prepared archives, count, identity and window. Empty windows are represented explicitly. This does not establish source identity, independently enforce immutability of the supplied file, prove archive uploads, authorize a live read, advance a cursor, or permit deletion. The caller must retain the same offline snapshot/approved high-water mark and verify the exact archive set before recording any durable receipt. Per-archive byte bounds still apply; this is not a general-purpose untrusted SQLite file ingestion interface.

Offline source-window readback reconciliation now requires the independently trusted coverage manifest, exact authorized tenant/database/router/ID bounds, and actual downloaded bytes keyed by the expected object names. It rejects missing, extra, duplicate or corrupt archive objects, repeated partitions, invalid counts, and duplicate/out-of-window source IDs across individually valid archives. Empty verified windows remain explicit. The bounded report includes the verified row/object counts and a SHA-256 of the trusted coverage manifest; this report is not a durable ACK, proof of source completeness beyond that trusted snapshot window, storage authorization, or permission to advance a live cursor. No R2 request or database write is performed.

Offline transfer orchestration now prevalidates the full prepared set and independent scope before issuing any adapter calls, limits stored bytes per window to 16 MiB (split larger windows without discarding rows), and uses a caller-supplied atomic create-if-absent and bounded read adapter. An existing object and a newly created object both require actual byte-for-byte readback; a conflicting object is never overwritten. A lost response or read failure propagates without a receipt; the caller must retain the identical prepared bytes and can safely repeat a conditional create after recovery. Empty windows issue no IO. The returned report is not a durable receipt, and no adapter is wired to a live R2 bucket or the generic receiver endpoint. The next gate is a verified, separately authorized private R2 adapter and durable spool/receipt integration; no provider permissions, paid capacity, production data or runtime services are changed.

Offline durable archive-window staging and receipt handling now use a dedicated internal table in the existing Oracle receiver private SQLite database. The explicit schema initializer is not called by normal receiver startup or generic /ingest; this is draft-only schema preparation, not authorization to initialize a production database. The caller must independently authorize the source scope and destination identity and bind the private transport to that exact destination. FULL synchronous and persistent journaling are required. Retain exact coverage and compressed bytes, reject changed retries for the same destination/window, enforce explicit total retained-window and logical payload-byte budgets (not a physical disk quota), and return a destination-bound receipt only after complete conditional create/readback and a successful local commit. Lost remote responses or failed receipt commits leave the original bytes pending; retries reverify and use the same bytes. A valid saved receipt represents a previously verified transfer, not a fresh remote availability check. No cursor, source deletion, retention, scheduler, generic receiver API or automatic schema change is introduced. Actual authorized private R2 adapter, destination configuration, measured disk/quota limits, restart/live restore and integrated tests remain gates. Do not mix BTRC/Flow/NAT spool records with this operational telemetry.

- Offline ping snapshot admission also counts SQLite source-value bytes in the same read-only transaction before fetching rows (512 rows / 4 MiB source bytes). Oversized windows fail closed; split by ID or reconcile an oversized individual record. No truncation or cursor advance. The existing canonical JSON and compressed-transfer caps remain separate.

Offline restart recovery can now enumerate pending archive-window identities for one independently supplied tenant/source database/router/destination. It reads bounded scope keys (no compressed payloads), excludes receipted windows, returns at most 100 windows in numeric source-ID order, and fails closed on corrupt/noncanonical keys or a pending spool exceeding the existing 10,000-window bound. No discovery call authorizes a transfer or advances a cursor; the caller must recheck the current destination/device grant before each delivery through the existing durable receipt path. No scheduler, live R2 adapter or automatic startup/schema activation is introduced.


The existing receiver now includes a draft private R2 S3-client adapter for conditional `PutObject` (`IfNoneMatch="*"`) and bounded streamed `GetObject`. Only a confirmed 412 `PreconditionFailed` is treated as an existing object; other provider/transport failures are not ACKs. Independently authorized destination, bucket, tenant, source database and router bind the allowed telemetry key prefix; the grant callback is rechecked for each remote request. The existing transfer coordinator still verifies exact retained bytes before committing its durable receipt. No SDK is installed, client constructed, endpoint exposed, or service activated by this adapter. Central enrollment must still supply and verify the actual signed TLS client, endpoint/account/bucket identity and restricted credentials, bind the adapter to the same spool destination, and authorize the exact grant before delivery (including saved receipts); test on an isolated destination before enabling any live integration. See https://developers.cloudflare.com/r2/api/s3/conditional-operations/ for the provider conditional-write contract.

Offline archive delivery now requires a separate current grant for the canonical exact window key (tenant, source database, router, ID bounds and destination), before reading the spool, before each transfer operation, before committing a receipt and before returning either a new or saved receipt. The private R2 adapter's bound delivery method derives destination, tenant, source and router from the enrolled transport, not duplicate caller-supplied routing arguments; its window authorizer also receives the bucket binding. Empty windows no longer bypass authorization. If revoked after remote readback but before commit, the window remains pending; if revoked after commit, historical receipt remains retained but delivery is withheld. An external grant check and local SQLite transaction are not atomic; this does not authorize cursor movement or deletion, and the actual central grant implementation, TLS endpoint/credential binding and end-to-end acceptance remain required. No live schema initialization, credentials or services are changed.
