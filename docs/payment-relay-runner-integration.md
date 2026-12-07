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
| `/network/collector/ubuntu`, Nodes | Real GitHub runner state, recent assigned jobs and test steps, exact job-log links, observed service state and optional runner/relay controls |
| Existing host action/release history | Retains protected request/claim/acknowledgment records and Oracle QA/release receipts |
| `tools/payment-relay` | Optional Ubuntu outbound transport and service template; requires explicit trusted provisioning |

There is no second Payment Settings page, parallel settlement engine, new D1
binding or new database migration. The existing frozen payment core and
RouterOS/PPPoE boundaries remain intact.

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

## Runner and relay operations

The node requires the actual GitHub runner repository, ID, name and installed
`actions.runner.*.service` unit from its root-owned local policy. It does not
interpret the separate Oracle deploy service as a GitHub Actions runner.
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
node scripts/test-payment-statement.mjs
python3 -B scripts/test-payment-relay.py
node scripts/test-payment-relay-transport.mjs
python3 -B scripts/test-collector-node.py
python3 -B scripts/test-collector-runner.py
node scripts/test-collector-host-control.cjs
BROWSER_BIN=/path/to/chromium node scripts/test-collector-workspace-browser.mjs
BROWSER_BIN=/path/to/chromium node scripts/test-payment-statement-browser.mjs
node scripts/test-mikrotik-pppoe-freeze.mjs
npm run typecheck
npm run build
```

The tests use synthetic receipts, isolated SQLite, mocked GitHub/systemd and
provider calls, and local browser fixtures. They do not validate live merchant
credentials, the provider's source-IP allowlist, a production host or the
completeness of customer migration.
