# DEMO Finance and Organization Sandbox

All sample data uses dedicated `demo_*` tables only. No rows are created in real branch, POP, finance, location, customer, invoice, payment, staff, payroll, gateway or inventory tables.

## Seed
After migrations, run against the intended demo database:
```bash
npx wrangler d1 execute isp-erp-db --local --file=./scripts/seed-demo-branch-finance.sql
```

## Delete all DEMO rows
```bash
npx wrangler d1 execute isp-erp-db --local --file=./scripts/cleanup-demo-data.sql
```
Cleanup removes only isolated `demo_*` rows and keeps schema. Use the same database target that received the seed. Back up first. No real payment, gateway call, SMS delivery, salary payment, refund or vendor settlement is executed by the sample records.
