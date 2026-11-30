# JupiterBD ERP Payment Gateway Requirements

This is a first-party implementation requirement for JupiterBD ERP. It defines behavior and interfaces only; do not copy provider SDK code, third-party ERP code, branding, or checkout assets.

## Required customer payment flow

1. An authenticated customer opens Pay Bill and chooses an outstanding invoice.
2. The server loads the invoice through the signed-in customer's identity, calculates its remaining amount, and creates one internal order / payment attempt. The browser cannot choose a different customer, invoice amount, currency, or order ID.
3. A server-side provider adapter initiates checkout with bKash, Nagad, or SSLCOMMERZ using the selected sandbox or live configuration, then returns only a validated HTTPS checkout URL.
4. Provider return URLs are for customer experience only. A return URL never proves payment.
5. Webhook / IPN callbacks are recorded idempotently, then independently verified server-to-server using the provider's Verify / Query / Order Validation API. A callback alone must never settle an invoice.
6. Settlement requires an exact match for internal order ID, gateway, merchant account, provider transaction ID, invoice, customer, BDT currency, expected amount, and a verified-success provider status. Risk / review statuses remain pending for staff review.
7. A single atomic state transition creates the payment ledger row, updates invoice paid / partial state and customer due, records the provider transaction ID, and writes an audit event. Replayed callbacks or retries must not create duplicate ledger entries.

## Mandatory capabilities

- Customer Pay Bill and invoice selection in the self-care portal.
- A central PGW adapter interface for bKash, Nagad, and SSLCOMMERZ; provider-specific request / response handling remains isolated.
- Separate sandbox and live merchant configuration per provider. Secrets and private keys belong in encrypted Worker Secrets, never in browser code or plaintext D1 columns.
- Checkout initiation, unique internal order IDs, transaction tracking, customer return URLs, IPN / webhook receipt, and provider verification / query APIs.
- Append-only callback / transaction event history with replay protection and an auditable state machine.
- Automatic payment-to-invoice reconciliation, payment receipt, invoice settlement, due recalculation, and an exception queue for mismatches.
- Duplicate protection at both API and database boundaries for idempotency keys and gateway transaction IDs.
- Failed / pending payment reporting, per-gateway transaction and success metrics, refunds / reversals, and bank settlement statement reconciliation.
- Role-based staff access and audit history for configuration changes, review decisions, refunds, exports, and reconciliation.
- Sandbox acceptance checks before enabling any live provider. A gateway is unavailable until its merchant onboarding, credentials, callback registration, and end-to-end verification are complete.

## Non-negotiable security checks

- Never mark an invoice paid from a browser redirect or unverified webhook body.
- Verify server-to-server and compare provider status, merchant identity, internal order ID, amount, currency, and transaction ID against the stored attempt.
- Accept callbacks only for an existing pending attempt; record duplicate callbacks but do not repeat settlement side effects.
- Keep idempotent settlement atomic. A second successful callback returns an acknowledgement without another payment, invoice update, receipt, or ledger post.
- Validate provider checkout URLs against the configured provider host before redirecting; do not accept a URL supplied by the customer.
- Do not log credentials, access tokens, private keys, card data, or full raw secrets. Store only the minimum provider evidence needed for audit and disputes.
- Never change live credentials, send a real charge, or issue a real refund during development / sandbox validation.

## Provider documentation and integration boundary

- SSLCOMMERZ's official documentation specifies session creation, IPN receipt, Order Validation, and says the IPN must be verified server-to-server before updating the merchant database: <https://developer.sslcommerz.com/doc/v4/>.
- bKash integration must follow the current merchant developer portal and the merchant's provisioned product/version: <https://developer.bka.sh/>.
- Nagad integration must follow the current official merchant / developer guide supplied during merchant onboarding. Do not derive production cryptography, endpoint URLs, or signatures from unofficial code snippets.
- Provider documentation and sandbox credentials are versioned integration inputs. Keep test and live endpoints and credentials separate.

## Current repository audit (2026-11-08)

- `app/routes/api.pay.tsx` intentionally returns HTTP 503 and states that payment confirmation is disabled until secure gateway verification exists.
- `app/routes/daily-collection.tsx` shows Webhook and Paybill history tabs, but explicitly says provider integration is pending and renders no provider transactions.
- `schema.sql` has legacy `payment_gateways` and `gateway_transactions` tables, but the current payment flow does not use them for provider checkout or verification. Existing POP PGW forms only register unverified references and settlement statements; they do not initiate a charge or settle a customer invoice.
- Manual staff payment entry, approval, unmatched-payment handling, invoice limits, and duplicate-reference checks are separate operational workflows. They do not satisfy online Pay Bill / PGW.
- Consequently, bKash, Nagad, SSLCOMMERZ checkout, webhook verification, automatic gateway reconciliation, gateway refund execution, and settlement matching remain incomplete. Do not label the provider flow live until sandbox and merchant verification are completed.

## Acceptance checklist

- [ ] Customer can securely view and select their own due invoice, then start checkout.
- [ ] bKash sandbox create / execute / query flow and failed / cancel / timeout cases are verified against current merchant docs.
- [ ] Nagad sandbox signing / encryption / initialize / complete / verify flow is verified against current official merchant docs.
- [ ] SSLCOMMERZ sandbox session, IPN, server-side order validation, cancel / fail / risk cases are verified against the official docs.
- [ ] Forged callback, mismatched amount / currency / merchant / invoice, duplicate webhook, concurrent callbacks, retry, and stale pending attempt cases are verified.
- [ ] Payment, receipt, invoice state, customer due, and audit history reconcile exactly once.
- [ ] Refund / reversal request, provider response, and ledger reversal are reviewed and reconcile exactly once.
- [ ] Gateway totals, failed / pending report, bank settlement report, and role-scoped export history reconcile against provider statements.
- [ ] Live secrets, callback URLs, provider merchant onboarding, and go-live approval are configured only after sandbox acceptance.


## Universal Biller and Bangla QR — synthetic foundation (28 Nov 2026)

The existing Settings → Payments → PayBill & Bangla QR Hub lists the requested MFS, aggregators, banks, BBPS and custom providers, plus Bangla QR acquirers. Existing encrypted merchant drafts and branch/POP visibility are reused; no new payment ledger, secret table or public callback route. Custom mapping supports bounded JSON paths and a strict scalar XML subset without entities, DTD, namespaces or executable expressions. Canonical fixture payloads are **not actual provider request schemas**; verify each versioned merchant contract, authorization and server-to-server status before enabling its adapter. BBPS and other non-BDT currencies are not yet supported by the BDT ledger. Do not request or use live API keys for implementation or synthetic tests. Owners configure their own credentials in the ERP when onboarding; synthetic signing keys are generated inside the test.

`workers/lib/universal-biller.mjs` has a mock-only fetch-bill/pay-bill adapter, raw-body HMAC binding to installation/provider/account/operation/nonce/time, optional exact trusted source-IP allowlist, timestamp checking, independent mock provider receipt comparison, and an injected fixture-store nonce/transaction lock. The test fixture demonstrates exactly-once synthetic ledger and a simulated queued (not ACKed) billing-origin PPPoE restore. The existing live PaymentSettlementEngine and provider endpoints are deliberately unchanged; an actual D1 atomic verified attempt/settlement transition, audited outbox/real router ACK, notifications and merchant contracts remain required. Never route synthetic settlements into an ERP business database.

Bangla QR uses an acquirer-issued static template (preserve merchant routing fields), EMV merchant-presented TLV/CRC-16/CCITT-FALSE, country BD/currency 050, and an explicitly approved dynamic profile with amount and invoice reference. The conservative ASCII/length subset is not full EMVCo or acquirer certification. Merchant ID, Terminal ID, BIN and template are stored in the existing HKDF/AES-GCM vault; a CRC alone never proves a payment, merchant identity or approval to change routing. QR rendering in PDF/customer portal/native app, verified acquirer dynamic issuance policy and webhook reconciliation are not yet wired. No real QR or charge is generated from a draft. Reference: Bangladesh Bank PSD circular 01/2021 (https://www.bb.org.bd/mediaroom/circulars/psd/jan062021psd01.pdf); EMVCo merchant-presented QR specification (https://www.emvco.com/documents-search/?post_id=12643&type=specifications).

Run `node scripts/test-universal-biller.mjs`; it is part of the existing direct Cloudflare full-build checks. No production settings, credentials, payment data or routers are modified by the tests.

### SSLCOMMERZ v4 validation contract (synthetic only)

The shared Biller module now checks an independently injected mock Order Validation response against the stored synthetic merchant/order identity, BDT amount in integer poisha, validation ID, bank transaction ID, success status and low-risk evidence. Currency conversion and high-risk/unknown responses remain rejected. This is a response-contract test, not authenticated provider transport or settlement. No raw card data is returned, no merchant endpoint is activated, and no API keys are required. Source: https://developer.sslcommerz.com/doc/v4/ (Order Validation API).

### shurjoPay verification contract (synthetic only)

The shared Biller adapter now tests the official [verification API](https://shurjopay.com.bd/frontend-developers/direct-integration-with-api) response shape (single array entry, successful code 1000, stored provider and customer order IDs, bank transaction ID, BDT amount and payable/received amounts). The documented example uses `recived_amount`; accept either spelling but reject conflicts. Decimal parsing is exact to poisha, with only zero trailing sub-poisha digits; discount, partial, foreign-currency, ambiguous and conflicting states fail closed. Supplementary success status strings are conservative synthetic allowlists pending merchant-version confirmation, not certified provider enums. The injected mock query represents authentication under the stored merchant account; the public response alone does not attest the account. No live HTTP request, token, checkout, settlement, router operation or new route is enabled. The real provider transport, merchant binding, independent sandbox acceptance and existing atomic settlement integration remain gates. [IPN integration](https://shurjopay.com.bd/frontend-developers/ipn-setup) requires independent verification before updating the merchant system.

### Stripe direct-account verification contract (synthetic only)

The existing shared module now tests the [PaymentIntent](https://docs.stripe.com/api/payment_intents/object) and expanded [Charge](https://docs.stripe.com/api/charges/object) response contract. The independently injected mock query selects the stored merchant account and intent; custom `erp_order_id` checkout metadata ties the intent to the stored ERP order. Both objects must confirm test mode, full BDT minor-unit capture, matching identities, no refund/dispute or open review, and no Connect transfer/on-behalf-of routing. This deliberately narrow direct-account synthetic contract does not certify merchant onboarding, provider transport, presentment availability, payout, refund reconciliation, or D1 settlement. No client secret or raw payment/payer data is returned.

### PayPal REST Orders v2 capture evidence (synthetic only; not BDT settlement)

The documented [REST currency list](https://developer.paypal.com/api/codes/currency/) (updated 17 Aug 2026) does not include BDT; Braintree or FX quote currencies are distinct products and not evidence of BDT PayPal REST checkout support. The isolated contract intentionally accepts only a small supported two-decimal currency subset (USD/EUR/GBP), matches the [purchase unit](https://developer.paypal.com/api/orders/v2/definitions/purchase_unit), order and independently queried capture, exact stored merchant/order/capture/invoice identity and amount. It rejects ambiguous, partial, pending, refunded or disputed evidence; the mock independently supplies sandbox account/refund/dispute attestations. The result has no settlement success status and explicitly denies settlement. It is not a live transport, FX quote, merchant eligibility guarantee, or permission to credit BDT invoices. Keep PayPal disabled for the existing BDT ledger until a separately reviewed currency/FX and merchant eligibility workflow is implemented and tested. No live keys, API calls, financial or router operations.

### bKash tokenized checkout v2 provisional response fixture (synthetic only)

The shared Biller module checks an independently queried sandbox checkout status against stored tenant, merchant account, ERP order/invoice, provider payment/transaction ID and exact BDT poisha. It rejects non-completed or authorization-only payments, mismatched IDs, conflicting legacy aliases, non-exact decimals, reduced refundable balance, and unknown refund/dispute or account evidence. It deliberately returns evidence with `settlementAllowed:false`, not a verified financial success receipt. This is distinct from bKash PayBill/VFCP and does not perform checkout creation, execution, refund, callback processing, or any network call. The v2 field names are provisional fixtures based on publicly described response examples; the official merchant-version reference (https://developer.bka.sh/) was not retrievable in this review. Confirm the official contract and onboarding independently before real transport; fixture envelope attestations are not native provider fields. No live API keys are required for tests. No change to existing payment flows.

### Nagad checkout provisional status evidence (synthetic only)

Use the stored Nagad payment reference for an independent authenticated status lookup, never the browser callback status. Keep a distinct stored provider attempt ID (5–20 alphanumeric characters in this fixture), rather than assuming the ERP order ID is the provider order ID. This narrow fixture binds the tenant, account, merchant, attempt, payment reference, issuer transaction reference, invoice and exact BDT poisha; unknown, non-success, refunded, cancelled, inconsistent or disputed evidence fails closed. The fixture's authenticated-readback, currency and review attestations are not native provider response fields. It returns no settlement success status and explicitly disallows settlement. Public community descriptions ([Nagad integration overview](https://ecash.bd/gateways/nagad/), [checkout concepts](https://nagad-sdk.tashanto.com/docs/concepts/)) are not the official merchant-version guide. Confirm the official status codes, fields, signature/authentication, supported HTTPS endpoint and onboarding before any real transport. No checkout, callback, ledger, router or credential changes are made; existing Nagad flows remain untouched.

### Synthetic provider receipt boundary

All seven provider-specific mock verifiers return evidence only, with `settlementAllowed:false` and no canonical `status:success`. The generic mock Biller rejects these evidence envelopes even if a caller injects a success status; its isolated settlement simulation accepts only its separate canonical fixture receipt. This is defense in depth, not a real-provider authorization or settlement implementation. No production route or ledger is changed.
