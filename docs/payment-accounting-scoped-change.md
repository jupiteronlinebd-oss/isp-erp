# Jupiter payment accounting: proposed scoped change

**Status: owner-approved scope, implemented and locally verified on 8 December 2026 (Asia/Dhaka).** The owner explicitly approved after the scoped Hard Warning: “হ্যাঁ, এই সীমিত পরিবর্তনের অনুমতি দিলাম”. The original proposal and pre-change diagnosis below explain the accepted boundary. The eight persisted-total gaps now report zero failures. See [implementation and verification](payment-relay-runner-integration.md#implemented-accounting-and-trace) for current behavior. No production financial repair or live activation has been performed.

This proposal reuses the existing PaymentSettlementEngine, payment_reference_registry, verified-order admission, invoice allocation rules and financial batch. It does not introduce another settlement engine, registry, financial ledger, or webhook contract.

## 1. Exact permission boundary

The only protected product file requested for scoped unfreeze is:

`app/lib/payment-settlement.server.ts`

Current SHA-256: `e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc`.

Permission is limited to:

1. Maintaining `invoices.paid_amount` and `invoices.due_amount` in the existing atomic settlement/approval batches.
2. Preserving admitted payer phone and entered customer code in existing payment metadata fields, and payer phone in the settlement record.
3. Calling a small schema/projection helper and adding a fail-closed guard for unexplained opening balances or inconsistent legacy paid invoices.
4. Maintaining `payments.applied_amount` as a compatibility mirror of the existing invoice cash allocation, where that field is supported, without changing the authoritative financial calculation.
5. Recording only the exact approved candidate hash in an appended `owner_unfreeze_records` exception after the owner explicitly approves this scope and the exact candidate passes the required checks. Preserve the historical `owner_confirmed_baseline` unchanged; a reviewed candidate is not a new post-live accepted baseline.

The exact owner permission request therefore names three files:

| File | Narrow permitted change |
|---|---|
| `app/lib/payment-settlement.server.ts` | Accounting and metadata changes enumerated above only |
| `docs/mikrotik-pppoe-installer-freeze.json` | Append the explicit owner unfreeze/candidate record only; preserve the historical baseline and all original hashes |
| `scripts/test-phase1-api-baseline.mjs` | Recognize exactly that approved candidate from `owner_unfreeze_records`, while continuing to enforce all historical baseline integrity and other protected files |

The phase-one regression pins the entire historical baseline digest (reported by root as `49540ca...4209`) and all fourteen additional protected file hashes. Keep that digest and the thirteen unaffected hashes unchanged. Candidate handling must reject an unknown hash, duplicate exception or missing candidate and must not permit a generic skip, disabled assertion or narrowed coverage. No freeze-guard source is being changed in this proposal. A later post-live owner confirmation would be a separate acceptance event, not something inferred from this code approval.

This permission does not include provider-verification, merchant-vault, tenant-policy, Payment Settings UI, credential activation, router behavior, an unauthenticated webhook, production financial repair, or changing the approval rules for manual entries.

Supporting unfrozen files may receive the corresponding helper, additive schema compatibility, metadata forwarding and tests. The approved manual submission path's invoice snapshot guard must remain intact.

## 2. Manual `amount = ?` guard: verified interpretation

Current `app/routes/api.payments.tsx` creates the payment with a guarded invoice subquery:

```ts
// Simplified to show the existing parameter relationship.
WHERE id=? AND customer_id=? AND amount=? AND reserved_total=?
// Bindings:
invoiceId, customer.id, invoice.amount, paid?.total || 0

// Separate INSERT values:
customer.id, allocation.applied, allocation.advance, discount, ...
```

`amount=?` compares the stored invoice amount against the invoice snapshot loaded before the write. It does not compare the bill to the received amount. Removing it would weaken concurrency protection.

The actual route was exercised through the existing SQLite fixture, with normal row-entry remarks supplied:

| Invoice | Received | Guard amount | Inserted invoice cash | Returned due | Submission | After independent approval |
|---:|---:|---:|---:|---:|---|---|
| 525 | 120 | 525 | 120 | 405 | 201, pending | partial |
| 525 | 380 | 525 | 380 | 145 | 201, pending | partial |
| 525 | 400 | 525 | 400 | 125 | 201, pending | partial |
| 525 | 500 | 525 | 500 | 25 | 201, pending | partial |

A synthetic concurrent invoice edit from 525 to 600 between the initial read and insert batch returned 409 and left no payment or reference reservation. The existing `scripts/test-bill-advance.mjs` also passed.

The diagnosis used the existing real-route SQLite fixture. Repository regressions are retained in `scripts/test-bill-advance.mjs` and `scripts/test-payment-approval-accounting.mjs`; they use synthetic data and do not issue production requests.

## 3. Current canonical behavior and the real gap

The actual `processIncomingPayment` already inserts the verified receipt's amount, records `completed` and `auto_settled` immediately when configured and admitted, and derives partial/full status from completed allocations. A verified 120 receipt against 525 does not create a 525 payment. No manual pending entry is created in this verified auto path.

Its invoice UPDATE changes status and paid date but never maintains the live `paid_amount` and `due_amount` fields. The same omission exists in `approveOrReject`. The synthetic canonical test reports eight persisted-total discrepancies, including 120 + 380 + 25 and a documented prior payment of 120.

Before the approved patch, `scripts/test-payment-partial-accounting.mjs --inspect` reported these gaps explicitly and its strict regression gate failed. The implemented candidate now passes that strict gate with zero persisted-total discrepancies.

Root's live read-only aggregate confirms the columns exist. It also confirms that row counts and raw totals on invoices 2 and 8 are not proof of double settlement: invoice 2 has two rows but one completed; invoice 8 has two rows and none completed. There were no duplicate nonblank normalized reference groups. This proposal performs no historical deletion, consolidation or balance correction.

## 4. Accounting definition and proposed SQL change

Retain existing invoice/payments semantics:

- `payments.amount`: cash applied to the linked invoice.
- `payments.advance_amount`: cash held as advance, excluded from invoice paid/due totals.
- `payments.discount_amount`: completed noncash discount allocation, reducing due but not increasing received cash.
- `invoices.paid_amount`: completed invoice cash, excluding advances and discounts.
- `invoices.due_amount`: issued payable invoice amount less completed invoice cash and completed payment discounts, floored at zero.
- Pending allocations reserve available balance but do not become paid cash.

Compute with integer paisa. The shared helper should emit SQL fragments only; it must not post a payment or become a second settlement service. For an invoice alias `invoices`, the intended expressions are:

```sql
cash_minor = (
  SELECT COALESCE(SUM(ROUND(p.amount * 100)), 0)
  FROM payments p
  WHERE p.invoice_id = invoices.id
    AND p.customer_id = invoices.customer_id
    AND p.payment_status = 'completed'
)

discount_minor = (
  SELECT COALESCE(SUM(ROUND(COALESCE(p.discount_amount, 0) * 100)), 0)
  FROM payments p
  WHERE p.invoice_id = invoices.id
    AND p.customer_id = invoices.customer_id
    AND p.payment_status = 'completed'
)
```

The existing invoice UPDATE then gains the following assignments in the same batch. These are explanatory placeholders for the helper's SQL fragments, not a standalone migration:

```diff
 UPDATE invoices SET
+  paid_amount = cash_minor / 100.0,
+  due_amount = MAX(0, ROUND(amount * 100) - cash_minor - discount_minor) / 100.0,
   status = CASE
-    -- Current cumulative completed-allocation comparison
+    WHEN cash_minor + discount_minor >= ROUND(amount * 100) THEN 'paid'
+    WHEN cash_minor + discount_minor > 0 THEN 'partial'
+    ELSE 'unpaid'
   END,
   paid_date = CASE
+    WHEN cash_minor + discount_minor >= ROUND(amount * 100)
+    THEN datetime('now') ELSE NULL
   END
 WHERE ...existing exact invoice/customer and payment-transition predicates...;
```

Use this in both `processIncomingPayment` and `approveOrReject`. Retain the existing registry reservation, payment insert/transition, settlement insert, ledger insert, order completion and audit in their current transaction. Preserve statement positions used by renewal/result checks. Do not add a second transaction or a post-commit invoice repair.

The unfrozen `api.payment-approvals.tsx` and `api.payment-reassignment-approvals.tsx` have their own existing invoice updates. They should use the same projection expressions when completing or moving allocations so the new caches do not immediately become stale. The amount/discount/advance and maker/checker rules stay unchanged. Any invoice-amount edit or creation integration must likewise initialize/recompute the cache rather than make it a new financial authority; scope that integration explicitly in the implementation diff.

The live-only `invoices.discount` field has no established repository calculation contract and all observed values are zero. Do not newly subtract it in addition to `payments.discount_amount`; that could count a discount twice. The issued `invoice.amount` remains the payable amount used by the existing application.

## 5. Historical/opening-balance discrepancy policy

Never compute the new total as `stored_paid_amount + new_receipt`. The cache can already be stale, and the completed ledger can already include the same receipt.

Before posting, read and validate the linked completed allocations. Reject automatic financial posting for review if:

- A nonnegative stored paid amount is greater than recorded completed invoice cash; an unexplained opening cache is not proof of received funds.
- The invoice is marked paid while its completed cash plus completed discounts do not cover its issued amount.
- A linked allocation has a different customer, invalid/negative/non-finite money or unsupported fractional precision.

The atomic admission/transition predicate must repeat the relevant discrepancy check, not rely only on a preflight read that can race. In the verified batch, the existing failed-payment-insert/NOT-NULL settlement boundary must still roll back the reference reservation and all financial writes. Preserve the manual approval batch's existing transition checks.

A documented imported payment is represented by its existing completed payment and finance-ledger record. The test now seeds those records for the prior 120 before expecting 120 + 380 = 500. An unexplained cache-only opening 120 must go to audited reconciliation, not be counted automatically or overwritten to zero.

Lower/stale cache values can be recomputed for the exact invoice as part of a newly authorized, verified posting. This is not permission for a global historical backfill. Existing genuine legacy paid records must not be reopened automatically.

## 6. Provider reference, UUID and payer/code metadata

Current canonical trace:

| Value | Existing destination |
|---|---|
| Provider transaction ID, for example a merchant `transaction_id` | `payments.reference`; `payment_settlements.transaction_id`; verified checkout's `provider_transaction_id` |
| Normalized provider reference | `payment_reference_registry.normalized_reference` |
| Generated internal UUID | `payments.transaction_id`; registry `source_id` |
| Numeric payment row ID | Finance ledger's `reference_id` |

The table is **`payment_reference_registry`**, not `payment_registry`. Keep these distinctions and their existing uniqueness checks. An internal UUID does not mean the provider transaction reference was lost in the canonical engine.

Proposed metadata-only additions:

```diff
 export type VerifiedIncomingPayment = {
   ...existing verified/order-bound fields...;
   senderNumber?: string;
+  enteredCustomerCode?: string;
 };

 // After the existing merchant authentication and claim verification:
 PaymentSettlementEngine.processIncomingPayment(env, {
   ...existing admitted values...,
+  senderNumber: row.debitMSISDN,
+  enteredCustomerCode: claim.client_code,
 });

-INSERT INTO payments(...reference,payment_status,approved_at)
+INSERT INTO payments(...reference,payer_phone,entered_customer_code,payment_status,approved_at)
 // Bind the admitted payer/code metadata; amount remains the actual receipt.

-INSERT INTO payment_settlements(...transaction_id,verification_source,...)
+INSERT INTO payment_settlements(...transaction_id,sender_number,verification_source,...)
```

Validate metadata types, finite lengths and control characters before preparing statements. Metadata must not override the verified merchant/order/customer/amount binding or act as authentication. Preserve the admitted original code for reconciliation. The existing verification helper can forward code, and optional admitted payer metadata, without changing the frozen provider verifier or inventing an inquiry contract.

### `applied_amount` compatibility decision

Live `payments.applied_amount` is nullable, while the repository's canonical calculation uses `payments.amount`. It must not become a competing balance source. Proposed behavior is to write it as an exact mirror of `payments.amount` for newly settled/approved records when the schema supports the column. Old null values remain unchanged. No automatic historical backfill is proposed.

The minimal patch may use a cached capability flag and omit that optional assignment where the field is absent. If repository schema parity is desired, add the nullable column through the same conditional schema mechanism, then test both capabilities. Either way, all invoice math continues to read `payments.amount` and excludes advance; it must never add `amount` and `applied_amount` together.

## 7. Schema compatibility and rollout

Live D1 already has invoice `paid_amount` and `due_amount`; repository fresh schema lacks them. A raw unconditional ALTER migration would fail on that installation.

Add an unfrozen helper, for example `app/lib/payment-invoice-accounting.server.ts`, providing the read-only SQL projection and per-binding schema capability check. Use `PRAGMA table_info` and conditional additive columns, following the repository's existing schema-compatibility pattern. Add `paid_amount REAL NOT NULL DEFAULT 0` and `due_amount REAL NOT NULL DEFAULT 0` only where absent; respect existing column definitions. Avoid table replacement, triggers and bulk balance updates. Any duplicate-column race should be handled narrowly, not by swallowing arbitrary errors. Required schema failure must abort before financial posting.

Fresh schema should include the required invoice columns. Existing invoices remain untouched by the migration; their cache becomes authoritative only through guarded projection of documented allocations. New invoice creation must initialize due consistently, or read projections must continue to derive it until that initialization path is integrated. Do not expose default zero as an unpaid invoice's financial truth.

No production migration, credential activation or deployment is included in this review artifact.

## 8. Required focused verification after approval

1. 525 invoice receives 120, 380, 400 and 500 independently: exact received cash; partial status; correct paid/due; no pending verified gateway record.
2. Cumulative 120 + 380 + 25: paid500/due25 before final25, then paid525/due0; renewal only on complete payment.
3. Completed cash500 plus discount25: paid_amount500, due0, paid status; finance cash500. Pending discounts and advance do not inflate paid cash.
4. Documented imported120 plus380 yields500/25. Cache-only opening120 and legacy paid-without-allocation reject without financial mutation.
5. Provider reference, internal UUID, registry ownership, payer phone and entered code survive round-trip; duplicate and concurrent retries cannot add a second payment/ledger entry.
6. Manual `approveOrReject`, existing approval route and reassignment projections synchronize the same fields without bypassing independent approval or changing submission guards.
7. Both existing live-like schema and fresh/missing-column schema work; optional applied_amount compatibility is tested present and absent.
8. Full relevant existing regression gates and freeze guard pass with the historical baseline/digest and all thirteen unaffected additional-file hashes intact. The one exact approved settlement candidate is accepted only through its appended scoped unfreeze record; unknown, duplicate and missing candidates fail the guard.

The current verified auto-settlement path should remain immediate when merchant identity, origin/auth contract, policy, order binding, invoice selection, reference uniqueness and configured auto mode all pass. Missing production activation evidence/configuration remains a separate, explicit blocker; this accounting patch does not bypass it.

## 10. Separately approved renewal-result correction

On 8 December 2026 the expired-access verification added the missing combined
fixture: a synthetically acknowledged automatic billing OFF followed by the
actual verified-payment engine. The real queue migration's audit trigger makes
one successful ON transition return two D1 metadata changes. The engine had
already queued ON but incorrectly returned `SKIPPED_MANUAL_BLOCK` because it
required exactly one metadata change.

After a new Hard Warning naming the protected core, candidate record and guard,
the owner explicitly replied: **“হ্যাঁ, এই সীমিত সংশোধন করো”**. This second
permission covers only the following return-result comparison in
`queueVerifiedPaymentRenewal`:

```diff
-if(Number(result[0]?.meta?.changes||0)!==1)return {state:"SKIPPED_MANUAL_BLOCK" as const};
+if(!(Number(result[0]?.meta?.changes||0)>0))return {state:"SKIPPED_MANUAL_BLOCK" as const};
```

The guarded SQL, SQL `changes()=1` audit predicate, deduplicated command and
exact-version ACK check are unchanged. The positive case now reports
`PENDING_ACK`, never an invented acknowledgment. Manual override, stale version
and replay remain blocked by their existing checks.

The manifest appends `payment-renewal-result-2026-12-08`, chaining the preceding
accounting candidate `e6008ba35f9c55dbae025548f6e97a377d0a95adc048de0502228df30d4439a5`
to `1074ed9c0d1ae0ee6a30a6b5b0bf8bb0cb45389ac4d99c86f2145f9b4863581c`.
The guard pins both approvals, the complete previous accounting record and the
original owner-confirmed baseline. This is candidate integrity with local
regression evidence; coordinated release, physical router acceptance and
post-live confirmation remain separate requirements.
