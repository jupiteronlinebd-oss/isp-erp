# JupiterBD ERP — Enterprise Phase 1: Read-only audit and rollout gates

Date: 2026-11-10. Scope: architecture review only; no production or runtime modifications.

## Verified repository observations
- `wrangler.jsonc` binds D1 DB, R2 CUSTOMER_DOCUMENTS and BACKUPS, KV CACHE; crons `0 2 * * *` and `*/5 * * * *`.
- No Cloudflare Queues producer/consumer or Workflows binding in `wrangler.jsonc`.
- `workers/app.ts` implements HTTPS router telemetry ingestion and D1-backed invoice notification dispatch.
- `app/lib/monthly-billing.server.ts` generates invoices with issueDate = `${period}-01`; scheduled run selects `monthly_billing_settings.billing_day`. This is not proof of compliance with default per-client billing-date issuance. Do not migrate or switch generation until audited.
- `app/routes/api.backup-preflight.tsx` explicitly reports backup runner unimplemented/uncertified. R2 binding and crypto self-test do not certify restorable backups.

## Safety gates before implementation
1. Preserve working MikroTik HTTPS push script, heartbeat/pings, and token handling. Do not change router configuration or commands.
2. Billing: document current monthly/per-client code paths and schema constraints. Enforce configured mode (fixed date vs per-client date), exact billing-date issuance, unique customer+period/cycle, grace, prepayment, discount approval, suspend/restore, payment idempotency and RBAC/audit; add tests first.
3. Cloudflare Queues is at-least-once, not exactly-once. Use stable job keys, transactional claim/outbox, deduplication, retry/backoff and DLQ; no automated disconnect until approved dry-run and rollback.
4. Add optional queue consumer in isolated feature branch and nonproduction bindings only. Do not turn on production producer or alter current invoice dispatcher until test evidence.
5. Workflows for multi-step approved operations only; steps must be idempotent.
6. Keep D1 for customer/invoice authoritative records; design Analytics Engine for aggregated metrics and R2 for compliant long-term archives after data-retention and access review.
7. Verify encrypted backup archive, integrity checks, and isolated restore before enabling schedules.
8. Optional Tunnel/Access only after device compatibility and staff/client portal access review; existing HTTPS push must continue to work.

## Acceptance tests
- Build/typecheck/unit tests green; billing date boundary tests Asia/Dhaka, month-end and leap-year cases.
- Retry same invoice job 2+ times yields one invoice and one permitted side effect; no duplicate payments.
- Failed SMS/router command retries without duplicate irreversible actions; DLQ visible to authorized staff.
- Offline/online telemetry and ping data unchanged in production.
- No D1 migrations, production queue bindings, token rotations, billing or router writes during Phase 1.
- Production deployment and real UI verification required separately; CI alone is not deployment evidence.

## Rollout
A. Read-only inventory and tests -> B. isolated queue prototype -> C. staging test with synthetic customers -> D. explicit review/approval -> E. gradual production activation with rollback.
