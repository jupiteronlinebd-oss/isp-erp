# JupiterBD ERP Backup Infrastructure Setup

This document describes the remaining production prerequisites for the dedicated R2 backup bucket.

## Provisioned in the feature branch

- R2 bucket name: `jupiterbd-erp-backups`
- Wrangler binding: `BACKUPS`
- Existing `CUSTOMER_DOCUMENTS` binding remains separate and unchanged.

The binding is committed to `feature/customer-portal-support-hardening`. It is not in production until the pull request is reviewed, merged, and deployed.

## Important status

The Admin Backup & Recovery page currently stores schedule preferences and backup run history. It does **not** yet create backup archives or run scheduled backups. Do not treat enabled schedule toggles as proof that backups are running.

## Production prerequisites

1. Confirm the R2 bucket `jupiterbd-erp-backups` exists in the same Cloudflare account as the Worker.
2. Keep the bucket private. Do not enable public access or custom public domains.
3. Deploy the `BACKUPS` binding only after PR review and explicit production approval.
4. Generate a dedicated 256-bit random backup encryption key outside source control. Store it as a Worker secret (for example, `BACKUP_ENCRYPTION_KEY`) using the Cloudflare dashboard or Wrangler secret management. Never place the value in Git, D1 settings, logs, screenshots, or email.
5. Design and implement a backup runner that exports the complete D1 database and required metadata, archives required R2 customer documents without moving or deleting originals, encrypts the archive before upload, and writes a manifest/checksum.
6. Implement verified retention, failure reporting, and email notifications. The email should contain status and a time-limited/private retrieval process, not an unencrypted archive attachment.
7. Implement restore tooling and test into an isolated test database/bucket before enabling any production schedule.

## Required restore acceptance checks

- Decrypt the archive using the configured secret.
- Verify archive checksum and manifest.
- Restore D1 schema and data into an isolated database.
- Verify uploaded file objects and metadata can be recovered.
- Verify application-level consistency for customers, invoices, payments, BTRC records, network records, and staff configuration.
- Record the restore test result and operator in the audit history.

## Schedule defaults

All schedule times are intended to use `Asia/Dhaka`:
- Daily: 02:00
- Weekly: Friday 02:00
- Monthly: first day of the month at 02:00, capturing the previous month's state.

The scheduler must explicitly read the saved Admin settings and must not run merely because the settings row has default enabled flags.

Cloudflare Cron Triggers are evaluated in UTC. Bangladesh Standard Time is UTC+6, so a 02:00 `Asia/Dhaka` backup run must be scheduled at 20:00 UTC on the preceding calendar day (`0 20 * * *`) and then checked against the saved local schedule before creating a run. Do not repurpose the existing `0 2 * * *` trigger: it currently runs other maintenance and BTRC tasks at 08:00 Bangladesh time. Weekly Friday 02:00 Bangladesh corresponds to Thursday 20:00 UTC; monthly day-1 02:00 Bangladesh corresponds to the previous month's final day at 20:00 UTC. The scheduler must evaluate the target local date after timezone conversion, including month/year boundaries.

## Do not

- Reuse or rename `isp-erp-customer-documents`.
- Make the backup bucket public.
- store encryption keys in repository files or ordinary Admin settings.
- Enable scheduled execution before a successful isolated restore test.
- Claim a backup is successful until the encrypted archive is uploaded and independently verified.
