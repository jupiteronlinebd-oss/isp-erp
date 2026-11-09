# Invoice generation modes — implementation checklist (Issue #210)

Approved modes: monthly fixed day (1–31, clamp to month end) and per-client billing date (default for new configuration; no early invoice).

## Verified gaps on main
- Scheduler currently checks a single monthly_billing_settings.billing_day and calls generateMonthlyInvoices for every eligible active customer.
- generateMonthlyInvoices currently uses the first day of the period as issue_date regardless of actual execution date.
- No customer billing_date column was found in code search; schema and customer create/edit forms must be inspected before enabling per-client scheduling.
- monthly_billing_settings billing_day and due_day have CHECK 1–28; migration must rebuild or otherwise safely change constraints for 1–31.
- Existing unique index (customer_id,billing_period) provides monthly idempotence; preserve it.

## Safe rollout
1. Inspect customer schema, customer form, billing-cycle/grace/expiry logic, auth permissions and audit infrastructure.
2. Add non-destructive migration for invoice_mode and client billing date; do not silently assign a new date to existing clients. Keep existing production mode/enablement until an authorized administrator explicitly chooses a new mode.
3. Extend settings API/UI with mode selector and fixed day, server-side role authorization, and audit records.
4. Split scheduler by mode; use Asia/Dhaka local date; clamp day to last day of month; only select clients due today in per-client mode. Compute issue_date as actual scheduled billing date; preserve existing invoice and payment records.
5. Ensure due_date respects each client's billing cycle and grace configuration; do not generate before the billing date. Never duplicate an invoice on retries or mode changes.
6. Test 5/15/25, 28–31, February leap years, scheduler retry, permissions, month boundary, existing clients without billing dates, and notifications.
7. Merge/deploy only after automated tests and migration review; avoid production data mutation in development.

This checklist is not a completed implementation. Do not enable per-client billing in production until all steps pass.
