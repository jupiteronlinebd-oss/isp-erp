# Cloud IP Log Report — phase 1 review

Reports → BTRC → Cloud IP Log Report. The supplied report establishes eleven columns, not the old server's collection protocol. This branch deliberately adds a bounded, permission-scoped read-only report and audited CSV on existing D1 Flow/NAT evidence. It does not turn on logging or modify existing senders. The sample PDF is not imported or published; fixtures are synthetic.

Router IP and MAC are session NAS IP and caller ID only when the historical session ID, router, username, address and observation interval match. They are not a direct exporter address/MAC guarantee; missing values stay empty. Flow and NAT are separate sources so they are never silently joined or counted twice. Original event rows are retained. A 24-hour query window and 1,000-row CSV ceiling are explicit; oversize exports fail, not truncate.

## Before collecting from the existing log server
- Identify the actual supported source transport and raw event schema using sanitized sample metadata. PDF is display output, not an ingestion contract. Verify event time/offset, exporter identity, source ID, protocol, source/destination tuples and translated tuple. Preserve source identity for idempotent retries.
- Keep the existing log server, MikroTik scripts and scheduler unchanged. Prefer an authorized local read-only export or parallel receiver; use existing authenticated accounting ingest only after validating its per-router enablement, source mapping and rate/batch limits. Do not send credentials or real customer logs into GitHub.
- Load-test bounded disk spool, retry, duplicate delivery, missing fields, timestamp skew, NAT mapping ambiguity, and source health. Verify genuine records against the original report and source IDs in an isolated environment. Estimate throughput/storage before any production activation; D1 must not be assumed suitable for unbounded packet logs.
- Restrict metadata to authorized staff, encrypt transport/storage, preserve the configured retention policy, and audit access/exports. No packet payloads or decryption. Do not widen role or branch access.
- Follow-up: verified raw collector adapter, explicit historical exporter/MAC fields where source supplies them, queued private CSV/XLSX/PDF range jobs with expiry/audit, real source acceptance. No claim of collection or PDF/XLSX readiness in this phase.

## Phase 2 bounded exports
CSV and native XLSX downloads and a print-ready landscape A4 HTML report (browser Print → Save as PDF) share the existing authorized row query, overflow refusal, no-store response and required audit insert. Export history lists only the current staff member's prepared reports, not completed downloads, and does not retain the sensitive filter strings. No asynchronous job queue or server-generated PDF is claimed. Raw collector activation remains pending source verification.
