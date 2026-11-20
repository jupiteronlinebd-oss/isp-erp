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
