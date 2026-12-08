# Payment reconciliation and Ubuntu runner integration

This change builds on the existing ERP Payment Matching and Ubuntu Collector
workspaces. It implements the reviewable portions of issue #1002 using the
current ERP source. It does not establish that a merchant integration or
Ubuntu installation has been activated.

## Where the work appears

| Location | Added behavior |
| --- | --- |
| `/billing/payment-matching` | Merchant CSV upload, read-only match/duplicate review and oldest-invoice allocation preview |
| `/api/unmatched-payments`, `intent: preview_statement` | Same-origin, permission-checked, bounded reconciliation preview |
| Existing bKash/Nagad PayBill query/payment routes | Configured merchant requests reach their existing authentication handlers without a staff session |
| Existing settlement, approval, reassignment and invoice writers | Cumulative cash/due totals, provider/payer trace, guarded financial snapshots and consistent new invoices |
| Existing Client Bulk Import | Explicit old customer-code mappings with preview, collision checks and atomic ownership verification |
| `/network/collector/ubuntu`, Nodes | Real GitHub runner state, recent assigned jobs and test steps, exact job-log links, observed service state and optional runner/relay controls |
| Existing host action/release history | Retains protected request/claim/acknowledgment records and Oracle QA/release receipts |
| `tools/payment-relay` | Optional Ubuntu outbound transport and service template; requires explicit trusted provisioning |

The implementation reuses the existing Payment Settings, financial tables,
settlement engine and installation D1 binding. Conditional schema compatibility
adds invoice `paid_amount` and `due_amount` only when absent. It does not backfill
historical balances. The owner explicitly approved the narrow payment-core
exception after the required warning; the historical freeze baseline, thirteen
other protected files and all 67 RouterOS/PPPoE/UI boundaries remain enforced.

Only the existing exact GET bill-query and POST bill-payment paths receive the
ISP merchant ingress exception. It requires the configured HTTPS origin,
environment, authentication contract, vault key and Authorization header.
The existing handler still validates the actual merchant credentials, customer
scope and payment proof. Dedicated SaaS commercial mode retains its separate
admission context and cannot fall back to ISP settlement. Unknown checkout or
generic webhook paths do not receive this exception.

## Merchant exports

| Export | Transaction | Payer | Reference | Channel column/value |
| --- | --- | --- | --- | --- |
| bKash PayBill | `Trxn.ID` | `FromWallet` | `Ref/CCode` | `ForType=BKASH_PAYBILL` |
| bKash webhook export | `Trxn.ID` | `FromWallet` | `Trxn.Ref.` | `TypeFor=BKASH_WEBHOOK` |
| Nagad PayBill | `Transaction ID` | `Payer` | `Reference` | `Type=NAGAD_PAYBILL` |

All three use `Amount`. Optional currency must be BDT. Files are limited to
128 KiB and 100 rows, with ten review rows per page. A merchant CSV is evidence
to review; it does not provide notification authentication or proof of funds.

The preview reuses the canonical strict customer-code resolver. Exact current
and `legacy_client_codes` mappings take priority. A code such as `7190` is not
assumed to be the new customer's numeric database ID. Archived or ambiguous
owners do not become another account through reference extraction.

The right side of `Id 313 >> 313`, a clearly labelled value such as
`Id no 522 Age 120tk pathano hoise`, and exact alphanumeric codes such as
`NBQP312` are supported. Extracted values remain review hints. A payer phone is
a review hint only when the reference is absent; an explicit unknown reference
does not redirect the payment to the wallet owner's account. Third parties can
pay another customer's bill.

Duplicates are checked across the entire uploaded file, including other pages,
and against the existing reference registry, payments, unmatched receipts and
checkout attempts. The server rechecks installation-wide payment permissions
and gateway policy. Branch-limited accounts cannot use an unscoped merchant
file to inspect other customers.

Allocation uses integer paisa and eligible oldest invoices, accounting for
existing completed and pending payment reservations. A 1,050 BDT row can show
525 BDT against each of two eligible invoices. **Each row is an independent
preview of current balances; other CSV rows do not reserve amounts.** No
customer, invoice, payment, reservation or provider order is written by this
feature. Actual posting retains the existing payment-entry, approval and
settlement checks.

## Settlement audit: 8 December 2026, Asia/Dhaka

The unused `markInvoicePaid` helper in `app/lib/db.ts` has been removed. It
accepted no received amount or transaction identity, marked an invoice fully
paid and inserted its entire amount in four payment columns. It had no callers
in either the reviewed branch or source commit
`81b6fc7a8d3281b6f7fa5b8a5cf5b4410541642e`, which is identified in the live
Worker deployment receipt. Its removal prevents future reuse of that unsafe
entry point; it does not establish that it caused historical payment rows.

The existing authenticated PayBill route already calls
`PaymentSettlementEngine.processIncomingPayment`. That engine uses the actual
receipt amount and the shared `payment_reference_registry` in one database
batch. The provider transaction ID is retained in `payments.reference` and
`payment_settlements.transaction_id`; `payments.transaction_id` is the ERP's
internal payment identifier. Preserve those distinct identities.

Actual-engine isolated SQLite checks confirm that a 525 BDT bill receiving
120, 380, 400 or 500 BDT stays partial, with the actual cash in its payment and
finance ledger. Verified auto-mode receipts do not create a pending manual
approval. Cumulative 120 + 380 + 25 becomes fully paid. Duplicate replay and
overpayment are rejected. The pre-change engine did not synchronize the existing
`invoices.paid_amount` and `due_amount` columns, and its PayBill path omitted the
admitted payer phone and entered customer code. The owner-approved correction
now writes these values in the existing financial transaction. The eight
previously reproduced persisted-total failures now report zero discrepancies.

The manual payment route's SQL `amount=?` predicate binds the previously read
**invoice amount**, not the cash being submitted. It is a concurrency guard.
The actual received cash is a separate INSERT binding. Route-level SQLite
checks accept each of the above partial payments as pending and reject an
invoice amount changed between read and write. This guard must remain intact.

Read-only production checks at 05:35 Asia/Dhaka found two rows totalling
1,700 BDT for invoice 2, but only one completed row; invoice 8 had two rows
totalling 2,500 BDT, neither completed. Both groups lack provider references,
but contain internal transaction IDs. There were no duplicate nonblank
normalized payment-reference groups. These aggregates alone do not prove
double settlement and do not authorize deleting or rewriting those records.

The 05:44 read-only schema check confirms that the deployed table is named
`payment_reference_registry`, with a unique normalized reference and a TEXT
`source_id` for the internal payment UUID. Product source contains no use of a
table named `payment_registry`. Creating that second name would not repair the
existing path. The current registry is empty and all 15 historical payments
lack `reference`; three also lack an internal transaction ID. Seven completed
rows have bKash/Nagad as their payment method. Those historical rows require
original receipt/statement evidence before adding a provider reference; method
labels alone do not establish that an authenticated gateway callback created
them.

No historical cash, discount, invoice status or opening balance has been
repaired automatically. The implementation derives completed cash and discount
allocations from recorded payments, preserves pending reservations, and refuses
unsupported legacy opening balances for review.

### Implemented accounting and trace

`paid_amount` is completed cash applied to that invoice. Completed payment
discounts reduce `due_amount` without increasing received cash. Advance cash
remains separate. Optional existing `payments.applied_amount` is mirrored from
`payments.amount` for newly settled/approved records, never added as a second
balance source. Manual submission retains its independent approval requirement.

| Issued bill | Received cash | Persisted paid | Persisted due | Status |
| ---: | ---: | ---: | ---: | --- |
| 525 | 120 | 120 | 405 | partial |
| 525 | 380 | 380 | 145 | partial |
| 525 | 400 | 400 | 125 | partial |
| 525 | 500 | 500 | 25 | partial |
| 525 | 120 + 380 + 25, distinct transactions | 525 | 0 | paid |

Real-handler local tests authenticate both bKash and Nagad Mode A callbacks
through the actual encrypted merchant configuration and canonical engine.
400 followed by a distinct 125 completes the bill; an identical callback retry
or changed-amount replay returns 409 and leaves financial state unchanged.
This is proof of the configured authenticated-callback contract, not a live
provider transaction or an independent provider inquiry.

Approval repeats the financial snapshot at the mutation boundary. A changed
amount, method, invoice, customer, cancellation or undocumented opening cache
cannot produce a stale ledger entry. Bulk approval remains atomic for all 100
selected payments. Reassignment validates both owners before schema writes and
both opening balances before reversal, then projects source and target only
after its exact replacement payment succeeds. The existing audit's required
action makes failed transitions roll back the entire batch. Queries and binds
are checked against [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).

New manual/monthly invoices initialize paid to zero and due to their issued
amount. Financial invoice edits and voucher changes update totals in their
existing guarded transaction; remarks-only edits preserve historical caches.

### Billing and matching audit interpretation

Amounts are calculated in integer paisa. A 133.33 bill receiving 133 retains
0.33 due; a distinct verified 0.33 receipt clears it in the actual-engine test.
That test does not establish a merchant's minimum transfer amount. No automatic
whole-taka write-off or historical rounding policy has been introduced.

Monthly generation already stamps `billing_period`, a generated UUID
`billing_run_id`, and an `invoice_generation_runs` record. It now rejects a
missing or invalid month before database access. Its existing duplicate query
also checks the issue month of legacy invoices whose period is NULL; the new
regression proves that behavior without backfilling an inferred period.
Missing legacy tags and differences from a customer's current monthly price
still require original issuance/edit records. A zero live-only
`invoices.discount` value does not negate recorded payment discounts or prove
that a past price/proration/voucher was incorrect.

Both strict phone matching and the canonical phone resolver reject multiple
owners. A synthetic seven-owner phone fixture returns `ambiguous_code`; an
explicit legacy code still resolves its exact owner. Verified unmatched
receipts use the existing `unmatched_payments` queue and staff workflow. No
parallel `pgw_*` ledger or replacement review panel is introduced.

## Runner and relay operations

The node requires the actual GitHub runner repository, ID, name and installed
unit from its root-owned local policy. Standard `actions.runner.*.service` units
and the existing custom `jupiterbd-oracle-runner.service` are eligible. A name
alone does not prove identity: bounded systemd properties, the executable and
the public local `.runner` registration must match the configured GitHub runner.
Observation uses a dedicated read-only credential and does not download raw
logs. The ERP displays bounded job, run, commit and test-step metadata, along
with its observation time in UTC+6. Full logs remain in GitHub through a
validated link.

Missing, failed or stale observations are unavailable, never inferred as idle
or successful. Optional service controls require trusted local opt-in, the
existing installation Super Admin/passkey flow and fresh evidence. Before a
runner control, the host independently checks GitHub identity and busy state
again. This is not an atomic drain of GitHub's job queue; a job can be
dispatched between the check and systemd execution.

The payment relay is disabled unless the merchant's actual contract requires
fixed egress and trusted policy explicitly selects it. Incoming PayBill
notifications and webhooks do not acquire a relay dependency. The Worker
transport uses the adapter's direct path when fixed IP is not required.

The optional relay accepts named, exact, trusted HTTPS operations. It signs
requests and replies, pins validated public DNS results, rejects redirects and
arbitrary destinations, and durably reserves a scoped request ID before any
provider request. It never retries an uncertain attempt or falls back to a
direct request. The local ledger stores fingerprints and transport outcomes,
not provider bodies or credentials. A running relay service still shows
merchant readiness as unverified.

See [Ubuntu host provisioning and observer controls](ubuntu-collector-operations.md#runner-activity-and-optional-fixed-ip-payment-relay)
and the [relay protocol and provisioning guide](../tools/payment-relay/README.md).
The ordinary application deployment does not update the root-installed node
manager, install the relay unit, enroll credentials or modify polkit. The
trusted node installer must be reapplied with the existing enrolled node
identity when activating the new host features.

## Merchant activation still required

The supplied exports describe transaction data, but do not specify the live
provider request/authentication/verification contract. Existing bKash/Nagad
route names alone do not prove that production payment acceptance is enabled.
The generic merchant webhook remains fail-closed in the existing core.

Before activating a merchant adapter, the concrete missing inputs are:

1. The merchant-approved bill inquiry/payment notification or checkout API
   specification, including authentication, signature verification, provider
   inquiry, acknowledgment/error behavior and retry identity.
2. The merchant's confirmed fixed-IP requirement for each outbound operation,
   approved source IP, approved HTTPS endpoints and securely enrolled
   credentials. A provider token lifecycle must be implemented inside a
   reviewed server-owned adapter; this generic transport does not invent it.
3. The reconciled old-code-to-new-customer migration. An old reference such as
   `7190` must map to the correct imported customer in `legacy_client_codes`.
   A high reference number alone is not a customer count.
4. Trusted Ubuntu/ingress provisioning and a merchant-approved end-to-end test
   that verifies one receipt, its duplicate retry, an unknown outcome and the
   canonical ERP settlement result.

This branch makes no remote database writes, production deployment, host
installation or provider request. It should remain a review branch until its
merchant and host activation dependencies are satisfied. It must also be
reconciled with the separately active D1 migration work before production
release; this patch changes no database selection or binding.

## Focused verification

Run from the repository with its normal Node dependencies and a provisioned
Chromium executable for browser checks:

```sh
node scripts/test-payment-invoice-accounting.mjs
node scripts/test-payment-partial-accounting.mjs
node scripts/test-payment-approval-accounting.mjs
node scripts/test-paybill-payment-accounting.mjs
node scripts/test-paybill-worker-ingress.mjs
node scripts/test-bill-advance.mjs
node scripts/test-invoice-editor.mjs
node scripts/test-billing-proration.mjs
node scripts/test-client-bulk-import.mjs
node scripts/test-payment-statement.mjs
python3 -B scripts/test-payment-relay.py
node scripts/test-payment-relay-transport.mjs
python3 -B scripts/test-collector-node.py
python3 -B scripts/test-collector-runner.py
node scripts/test-collector-host-control.cjs
BROWSER_BIN=/path/to/chromium node scripts/test-collector-workspace-browser.mjs
BROWSER_BIN=/path/to/chromium node scripts/test-payment-statement-browser.mjs
BROWSER_BIN=/path/to/chromium node scripts/test-client-import-ui-browser.mjs
node scripts/test-mikrotik-pppoe-freeze.mjs
node scripts/test-phase1-api-baseline.mjs
npm run typecheck
npm run build
```

The tests use synthetic receipts, isolated SQLite, mocked GitHub/systemd and
provider calls, and local browser fixtures. They do not validate live merchant
credentials, the provider's source-IP allowlist, a production host or the
completeness of customer migration.
