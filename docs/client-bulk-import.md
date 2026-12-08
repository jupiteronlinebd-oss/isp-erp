# Importing customers with old payment codes

Use the existing **Customers → Bulk import** page. The importer accepts an
explicit **Legacy Client Code** column, also recognized as **Old Customer ID**,
**Old Customer Code**, or **Old Client Code**. This connects a customer's old
payment reference to their current ERP customer record in `legacy_client_codes`.
It does not replace or renumber `customers.id`.

The feature prepares the existing import path for the old customer population.
It does not supply the old export or perform a live migration. A highest observed
reference such as `7190` is not evidence of the number of customers: the approved
source export must establish the actual population and identifiers.

## Source columns and review

| Source value | Import column | Result |
| --- | --- | --- |
| Exact old customer identifier, such as `00007190` or `NBQP312` | Legacy Client Code | A literal alias pointing to the selected or newly created ERP customer |
| Current PPPoE login, if available | PPPoE ID | Used to recognize an existing customer; retained for a new customer |
| Current ERP customer code, if available | Customer Code | Used to recognize an existing customer; retained for a new customer |
| Customer's name | Client Name | Required when there is no PPPoE ID |
| Customer's own contact number, if available | Mobile | Profile information; not a substitute for a verified old-code mapping |
| Reviewed package, router, branch and POP | Package / destination selection | Existing package and staff-scope validation applies |
| Source outstanding balance | Balance Due | Import metadata only; it does not create an invoice, payment, credit, or ledger balance |

Keep old identifiers as **text**, including leading zeros. `00007190` and `7190`
are different aliases. Comparison is case insensitive, consistent with the
existing alias table. The importer trims surrounding whitespace and accepts up
to 64 ASCII letters, digits, or the separators `.` `_` `/` `+` `-`; an alias must
start with a letter, digit, or `+`. An identifier containing other characters
needs source review. Do not paste a payment message such as `Id 313 >> 313` into
this column: transaction-reference parsing belongs to payment matching.

Use a real customer export, not a list inferred from payment amounts or wallet
numbers. It must identify each old customer and provide enough current identity
information to distinguish customers already in the ERP. Shared payer wallets
do not establish customer ownership. Customer passwords are not required for
this mapping.

Do not copy an old plaintext password into Legacy Client Code or into the
historical `customers.portal_password` column. Neither field is a credential
import destination. The current portal uses `customer_portal_auth` with
`password_hash`, `password_salt`, and `iterations`; its existing authenticated
**Client Portal Manage** set/reset action calls the password-hashing path. Use
that credential creation or reset flow when portal access is needed. This
customer/alias import changes no authentication field and requires no passwords.

**Skip** remains the default duplicate mode. It leaves both an existing customer
and their alias mappings unchanged. To attach an old code to a customer already
in the ERP, the administrator must deliberately select **Update**, include that
customer's exact current PPPoE ID or customer code, and review the preview.
Update requires the existing customer-update permission. Supplied profile
fields are updated under the existing import rules; omit fields that should not
change. Current identifiers and numeric primary keys are not rewritten.

## What happens during an import

Preview shows the old code alongside current identifiers and does not write
customers, alias mappings, jobs, or receipts. Commit recalculates the plan against
the current database inside the existing atomic D1 batch.

- An accepted new row creates a customer and its alias together.
- An accepted update adds the alias only for that row's resolved customer.
- A code already owned by another customer, an ambiguous combination of keys,
  an archived owner, a dangling alias, or an owner outside the staff's allowed
  scope is held for review. The importer never transfers an existing alias.
- Repeated identifiers, including different keys resolving to the same existing
  customer, are skipped. This applies within a chunk and to earlier committed
  chunks in the same job. Review skipped rows if a source contains several
  historical codes for one customer; additional aliases need a separate reviewed
  update, not a second competing customer row in the same job.
- The alias owner is checked before the transaction completes. Failure rolls back
  the entire chunk, including customer changes, mappings, receipt and progress.
- Repeating the same chunk returns its saved receipt. Reusing that chunk with
  changed rows is rejected. After commit, raw source payloads are cleared from
  import results. Only a job-scoped old-key fingerprint remains in that payload
  for duplicate checks, including codes declared by skipped rows. The existing
  result identity columns continue to hold current code and username.

The configured default remains **5,000 rows per file**, committed in **250-row
chunks**. Split a larger approved source into reviewed files with a manifest
recording their order and row ranges. For example, 7,191 actual source rows fit
in files of 5,000 and 2,191 rows. This example does not assert the real customer
count. The administrator's existing configurable row-limit control remains
available; this feature does not raise it automatically.

## Staging and the ten-D1 migration

This feature uses the existing installation-scoped `env.DB` importer. It adds no
database UUID, alternate customer writer, new migration tool, schema change, or
automatic activation. The existing legacy-code and bulk-import migrations must
already be present in the destination.

The ten-D1 work tracked in issue **#524** must establish the canonical writable
Business database before a production customer import. Customers, their aliases,
and import jobs, chunks, results, metadata and guard must share the same atomic
database transaction. The existing importer also validates staff scope, package,
router and customer-device ownership through its canonical database queries. A
draft table-role manifest alone does not make these cross-module dependencies
available: the reviewed runtime binding and any qualified atomic-core layout or
adapters must preserve those checks before activation.

Coordinate customer loading with the existing migration's single-writer and
cutover process. Do not import independently into the old ERP database and a new
Business database, switch bindings during an unfinished job, or run another
customer loader alongside it. A snapshot of the new ERP's small existing
customer table is not the missing export from the old portal.

Use this sequence with the existing workflow:

1. Obtain the owner-approved old customer export. Record its source date, exact
   row count, file hash, identifier format and any exclusions in the migration
   manifest. Confirm that identifiers with leading zeros survived export.
2. Reconcile current customers and reserved old codes before import. Determine
   the intended current identity for every row that should update an existing
   customer. Resolve duplicate ownership and archived-customer cases explicitly.
3. Use an isolated staging copy with the qualified canonical schema and import
   permissions. Preview each file using the intended destination and duplicate
   mode. Resolve review rows before committing, and account for every skip.
4. Commit and retry a representative staging chunk to confirm receipt replay.
   Reconcile customers, exact alias-to-owner links, completed offsets and source
   row totals across all files. Keep the database identities and unrelated
   financial records unchanged by this import.
5. Follow the already approved #524 backup, writer cutover and release gates for
   the exact production destination. Run only the reviewed files through this
   importer, retain their receipts, and reconcile the same postconditions.

Local automated coverage uses the real importer SQL and alias guard migration
in SQLite. It includes leading-zero preservation, preview without writes,
reviewed updates, conflicts, archived and dangling owners, concurrent changes
after preview, duplicate receipts, whole-chunk rollback when an alias write is
lost, and 7,191 **synthetic** mappings across two files. These tests do not load
or inspect production customer records and do not qualify the production
ten-D1 cutover.

Run the focused regression test with:

```sh
node scripts/test-client-bulk-import.mjs
```

The route's visual regression reuses the existing ERP shell preview. It loads a
synthetic CSV, permits only local preview requests, and checks phone/desktop
layouts in both themes, editable old codes, automatic column mapping and
contained table scrolling:

```sh
BROWSER_BIN=/path/to/chromium node scripts/test-client-import-ui-browser.mjs
```
