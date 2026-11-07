# Demo location data

This repository includes an optional, idempotent sample hierarchy for testing the location configuration screens:

- Zone: DEMO - Dhaka North
- Sub Zones: DEMO - Mirpur, DEMO - Uttara
- Boxes: two under each Sub Zone

All records use a `DEMO -` name prefix and `DEMO-` codes. The script creates no customers, invoices, payments, staff, or network devices. It does not assign any existing customer to a demo Box.

## Safety

The script is **not** part of deployment and is not run automatically. Review the target database before executing it. It is safe to execute more than once because inserts are idempotent.

For a local development D1 database:

```bash
npx wrangler d1 execute isp-erp-db --local --file=./scripts/seed-demo-locations.sql
```

Do not run against the remote/production database unless you explicitly want these demo-labelled configuration records there.
