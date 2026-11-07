# DEMO Branch / POP Finance Suite

This is an isolated sample dataset for local UI and workflow testing. It is not production accounting data.

## Included sample scope

- Two demo branches: Dhaka and Chattogram.
- Three demo POPs: Mirpur, Uttara and Agrabad.
- Separate DEMO branch-wide and POP cash/bank accounts.
- DEMO-only opening ledger entries with small sample amounts.
- One pending branch-to-POP transfer request (only when an admin staff record exists).
- Separate `demo_branch_pop_operations` register with sample SMS credit sale, expense, refund, salary, salary advance, purchase and inventory receipt rows.

All sample codes and references begin with `DEMO-`; descriptions explicitly identify the entries as demo. No customers, invoices, actual payment records, employees, vendors, gateway charges, or real payroll records are inserted.

## Run locally only

1. Use a disposable local D1 database.
2. Apply the repository migrations locally first.
3. Run:

```bash
npx wrangler d1 execute isp-erp-db --local --file=./scripts/seed-demo-branch-finance.sql
```

4. The script is idempotent for its fixed demo codes and references.

**Never run this script against the remote/production D1 database.** The script is not referenced by deployment workflows and is not run automatically. To reset a demo database, discard/recreate the local database rather than deleting ledger rows manually.

## Workflow status

The operational register is sample/test data, not a production posting engine. Approvals, balance movements, SMS provider delivery, payroll disbursement, refunds and purchase settlement must be implemented and validated as independent server-side workflows before real use. Existing transfer UI/API is separate and must not be treated as production-ready branch/POP transfer posting solely because the demo request row exists.
