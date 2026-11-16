# JupiterBD ERP — Cloudflare-native master upgrade (safe phased implementation)

## Non-negotiable compatibility boundaries

- Production remains **Cloudflare Workers + D1 + R2 + KV**, with private GitHub source and a single active `wrangler.jsonc`. Do **not** add a competing `wrangler.toml`; its settings could conflict with or replace production bindings, routes and Cron Triggers.
- Keep `compatibility_date: 2026-10-23` (do not downgrade to 2026-01-01) and `nodejs_compat`, which are already deployed.
- Retain both original triggers: `0 2 * * *` (HRM security archive, read-only storage governance, guarded auto-suspend, BTRC monthly DIS), and `*/5 * * * *` (monthly billing on the configured local date/time and notification queue). Add `5 18 * * *` for 00:05 **Asia/Dhaka** instead of replacing either original trigger.
- No automatic 30-day deletion of logs, PPPoE history, BTRC records, customer data, accounting, audits, NID/KYC, invoices or backups. Their retention requirements are longer than 30 days (BTRC operational logging requires a multiyear policy and DIS snapshots a five-year policy). Only a later, separately approved and certified TTL cache policy may prune *new* non-authoritative cache entries.
- Preserve existing MikroTik API-SSL and outbound Router Agent/HTTPS telemetry scripts, credentials, PPPoE secrets, PPPoE command queues, ACKs, OLT SNMP collectors and network monitoring.
- Never delete or replace existing bKash/Nagad merchant/webhook infrastructure. Public payment confirmation stays disabled until merchant-specific signatures, transaction verification, idempotency, replay protection and reconciliation are implemented.

## Phase 1 — implementation in this change

- Read-only billing/expiry preflight at `5 18 * * *`, which means 00:05 local Dhaka the **next** calendar day.
- Count active PPPoE, expired and expiring today, those expiring in 3 days, with archived/inactive and VIP accounts excluded from actionable candidates.
- New protected endpoints: `GET /api/cron/daily-billing` (preview only, staff billing.view), and `/billing/daily-operations` (protected UI). POST to the API returns 405.
- Show the preview from the existing Billing page. No billing, SMS, wallet or router mutation is performed by this new Cron. The existing `*/5` invoice job remains authoritative and administrator-configurable.
- Add isolated SQLite and source contract regression tests for cron preservation, date rollover, status filtering, RBAC and no destructive actions.
- This phase requires **no database migration**. The named `migration_safe.sql` does not exist in the current repository; do not invent or auto-apply tables to the production D1 before workflows, constraints and backup/restore checks are defined.

## Later phases — specifications, **not** enabled in this PR

### MikroTik connectivity
1. Audit existing production `cloudflare:sockets` API-SSL client before any refactor. The externally supplied `router-adapter.js` is **not production-safe** as provided: it appends zero-length terminators per word, does not fully read length-framed reply sentences or verify `!done` / `!trap`, and its parser uses invalid object keys. Reuse the existing tested RouterOS codec instead.
2. Keep 8729 API-SSL as the default. `cloudflare_rest` may be added only through an authenticated HTTPS Tunnel origin with strict TLS and constrained routing. `direct_api` 8728 is plaintext: do not expose credentials publicly; restrict to a trusted private deployment context or leave disabled pending security review. Workers cannot open direct sockets to private LAN/CGNAT addresses; use outbound Agent or a trusted relay.
3. Treat `pppoe-manager.js` and `network-monitor.js` as future facade/module boundaries, not permission to delete working TypeScript handlers. Implement adapters and tests first, migrate traffic gradually and support a rollback flag.
4. Read-only SNMP must operate through the existing LAN Collector, never raw arbitrary Workers UDP to private OLTs.

### Billing, payments and SMS
- For auto-disable after expiry, enforce active billing, grace period, VIP, manual override, unique PPPoE username and unambiguous router mapping; queue through the existing Router Agent with versioned ACK, dry-run comparison, audit and admin **opt-in**. Never write directly to a RouterOS device without verification.
- For 3-day SMS reminders, require approved SMS provider credentials stored in secret bindings, validated sender ID, customer notification preference, rate limits, per-client/day idempotency, audit and opt-in.
- Add provider-specific payment gateways (bKash, Nagad, Rocket, SSLCommerz, Cash/Send Money) as separate adapters, preserving existing external webhook routes. Gateway secrets must never be returned to frontend or stored as plaintext in D1. All incoming payments require server-to-server verification, signature/replay/idempotency controls, and explicit unmatched-payment workflows.
- Public `/pay` must not reveal subscriber details from an unauthenticated PPPoE username lookup. Use a limited invoice token or verified Customer Code + OTP, with server-verified transaction settlement. Do not confuse PPPoE usernames with merchant PayBill Customer Codes.
- Client `/portal` should be a routing alias only after current authenticated `/client/*` sessions, GPS and permissions are reviewed; no bypass to client profile data.

### Resellers, POS, field tracking and dashboards
- Design a dedicated reseller prepaid ledger with double-entry credit/debit, idempotency keys, owner-scoped access, approval and settlement; never change existing subscriber balances without a vetted migration.
- Design independent external POS walk-in customer sales with stock reservations, invoices, receipts, refunds and audit. Keep existing `/modules/inventory` and branch-scoped inventory history intact.
- Surface field tracking only within existing staff location/consent/RBAC retention and audit controls; not as a new unbounded live staff location feed.
- Link router CPU/RAM/traffic, invoices, tickets, SMS, inventory and wallet widgets via the existing role-based dashboard, without replacing the page shell or making stale telemetry appear online.

## Change-control checklist before any future production writes

1. Verified D1 backup and isolated restore; review unique indexes and foreign keys.
2. Use only reviewed, additive `CREATE TABLE IF NOT EXISTS` / `INSERT OR IGNORE` migrations for wholly new tables, with no data truncation, implicit resets or destructive backfills.
3. Unit + integration + router-agent version compatibility tests and a fully green ERP build.
4. Explicit admin opt-in for account disabling, SMS sends, payments and retention jobs.
5. Rollout to one marked **test** PPPoE account on JOS-R5, confirm RouterOS `disabled` and exact versioned ACK, then expand carefully. Never test on live production subscribers by surprise.
6. Record recovery/rollback steps and retain old webhook URLs.

### Phase 1 deployment scope

Only the read-only UTC 18:05 preflight, its protected UI/API and tests are within scope. No customer-facing payments, billing invoice changes, user disconnections, routers, secrets, DNS, SMS dispatch, database migrations, retention deletions or existing webhook endpoints are changed.
