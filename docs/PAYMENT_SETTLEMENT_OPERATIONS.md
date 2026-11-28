# JupiterBD ERP — Payment Settlement rollout

Read /AI_RULES.md before any code change.

## Routes
- Settings > Payments: /settings/payments (per-gateway Auto / Manual selector; admin edit)
- Billing > Payment Settlements: /billing/payment-settlements
  - Pending manual payments
  - Auto-settled history
  - Rejected
- Legacy customer payment entry and approvals remain at existing URLs. No active merchant, RouterOS or telemetry credentials are rotated.

## Source of truth and zero-data-loss design
- Existing payments, invoices and finance_ledger_entries stay authoritative.
- Additive D1 migration: migrations/0137_payment_settlement_migration.sql.
- New payment_settlements rows uniquely reference existing payments.id. The original payment ledger, customer data, invoices, gateway reconciliation statements, history and audit are preserved.
- No existing settled payment is re-created or changed by the migration.
- Gateway modes default to **manual**: bKash, Nagad, Rocket, SSLCommerz, Manual Send Money, Cash.
- Previous manual payment records are surfaced through the existing payments table, so a new table is not a parallel ledger.

## Manual Settlement
- Requires login and the billing.collect permission.
- Non-admin reviewers must have matching Branch / POP scope and unambiguous customer-to-router mapping. An unmapped or conflicting customer is denied; it is never assigned a guessed branch.
- The person who entered or received the payment cannot approve or reject it.
- Approval requires an active Finance Account whose account_name matches the payment method (e.g. bKash, Nagad, Cash).
- Successful approval atomically transitions the existing payment, recalculates invoice status, makes an idempotent finance ledger entry and writes an audit + settlement decision.
- Reject never posts money to the ledger. Both endpoints require same-origin staff requests.
- The button is deliberately labelled **Approve Settlement (review ON)** because approval **must not automatically override** a manually disabled PPPoE account, account security restriction or unverified router status.
- After approval, use the existing versioned Router Agent ON/OFF control only after confirming the account is eligible. Do not present a Pending Sync as an acknowledged live ON state.

## Auto Settlement availability and merchant webhooks
- The configuration selector exists, but this repository's api.pay action explicitly rejects client-claimed online payments pending provider verification. The repo's Payment Gateway Requirements also requires merchant-signed callbacks and independent server-to-server verification.
- **Do not enable automatic financial settlement from unsigned callbacks, customer-entered TxIDs or browser redirects.**
- PaymentSettlementEngine.processIncomingPayment is a fail-closed private integration boundary pending real merchant-specific verification adapters; no new public webhook route or merchant URL is created by this update.
- A future adapter must verify merchant account, gateway order, invoice, customer, BDT amount, transaction ID, status and replay/idempotency before invoking this engine. Verify provider integration in sandbox before any live merchant activity.
- If merchant callbacks are served by a separate Cloudflare Worker or an external platform, they must be audited and connected explicitly; do not silently replace their URLs or credentials.
- An Auto mode choice never grants an unauthenticated user the ability to mark an invoice paid.

## Known scope limits
- Encrypted merchant credentials, checkout order validation and real bKash/Nagad/Rocket/SSLCommerz callback adapters are **not implemented in this repository**. The mode selector does not by itself activate any merchant.
- Fully automatic PPPoE restoration after payment is **not enabled** because the current billing and network state model must first distinguish billing-origin suspension from operator-imposed manual OFF and confirm a RouterOS ACK.
- End-to-end provider sandbox testing and live POP/branch mapping validation are still required before a production go-live.
- Existing network monitoring and CCTV FIFO storage are separate features; no customer or accounting records are eligible for telemetry cleanup.


## Legacy PayBill compatibility discovery (2026-11-28)

Observed metadata-only paths (HTTP 200 at the legacy origin, not evidence of successful settlement):
- GET /api/bkash-billquery
- GET /api/nagad-billquery
- POST /api/bkashPaymentNotification

The same existing api.pay resource module and PaymentSettlementEngine host the draft compatibility boundary. No tenant host, credential, customer data, provider status code, or API base URL is hardcoded. Unknown/redacted Nagad settlement and BillTransaction paths are intentionally not registered. The public aliases return 503 until an official provider adapter is installed; wrong methods return 405. The legacy /api/pay POST remains unchanged. The adapter interface requires a verified tenant deployment/host, independently provisioned DB, verified sandbox merchant, branch/POP and existing checkout attempt identity. It reuses the existing read-only inquiry and processIncomingPayment; the latter is still fail-closed, not a settlement implementation. No write, provider success acknowledgement, live credential change, router command or payment replay is performed.

Before merge/activation: obtain the provider-approved request fields, authorization/signature and response contracts; establish verified tenant host/merchant assignment; validate callbacks server-to-server against the existing checkout attempt and atomic idempotent settlement; exercise actual provider sandbox, cross-tenant and branch/POP negative checks, duplicate/replay, failed/partial payment, manual/auto and audited billing-origin renewal. The captured response HTTP status alone does not establish a successful transaction. Do not reroute the old payment origin or modify registered live callbacks. Run the existing synthetic tenant-business-boundaries and payment-settlement tests and full build before release.
