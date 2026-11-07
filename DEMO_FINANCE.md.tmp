# DEMO Branch / POP Finance

All sample records are stored only in dedicated `demo_*` tables. They do not enter live `branches`, `pops`, `finance_accounts`, `finance_ledger_entries`, payment, customer, invoice, staff or payroll tables.

## Install (disposable local D1 only)
```bash
npx wrangler d1 execute isp-erp-db --local --file=./scripts/seed-demo-branch-finance.sql
```

## Remove all sample rows
```bash
npx wrangler d1 execute isp-erp-db --local --file=./scripts/delete-demo-branch-finance.sql
```
The delete script clears only rows in the dedicated demo tables and leaves their empty table structure. No real accounting rows are deleted.

The demo suite includes 2 branches, 3 POPs, 5 demo accounts, 5 sample opening ledger entries, a pending sample transfer and operations for SMS credits, expenses, refunds, salary/advance, purchase and inventory. These are illustrative only: no actual money, SMS, gateway, employee, vendor or customer transaction occurs.
