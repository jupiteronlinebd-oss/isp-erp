# Branch / POP Demo Scope and Acceptance Checklist

## Demo-only boundary
- Prefix all sample branch, POP, account, operation, transfer and ledger references with `DEMO-`.
- Use only disposable local D1 for sample data.
- Never seed production customers, invoices, payments, employee payroll, vendor payments or opening balances.
- No live bKash/Nagad/SSLCommerz calls; gateway views remain empty until credentials and callbacks are configured.
- Demo records must not be counted in real financial reports.

## Demo workflow coverage
1. Company / Head Office → Branch → POP ownership.
2. Branch-wide and POP-specific finance accounts.
3. Branch funding to POP and POP return/settlement.
4. SMS credit allocation, unit balance, provider consumption, credit sale and receivable.
5. Expense requests and maker-checker approval.
6. Refund request and approval without touching a customer invoice.
7. Salary and salary advance sample registers.
8. Purchase and inventory receipt sample registers.
9. Branch/POP ledger, consolidated Head Office report and reconciliation.
10. RBAC by branch/POP scope, no self-approval, audit trail and reversal-only correction.

## Acceptance rules before any real accounting use
- Each financial operation carries branch_id, optional pop_id, unique reference, creator, approver, status and timestamps.
- A posted transaction is never hard-deleted; corrections use paired reversal entries.
- A transfer approval posts exactly one debit and one credit atomically, with matching owner scope.
- Insufficient funds and duplicate requests are rejected server-side.
- Staff outside a branch/POP scope cannot list, create, approve or post its transactions.
- Head Office consolidated reporting is read-only across all branches.
- DEMO rows are excluded from real reports by explicit environment/record filtering.
- No actual provider integration or money movement is simulated as successful.

The local seed is provided in `scripts/seed-demo-branch-finance.sql`; see `DEMO_FINANCE.md`.
