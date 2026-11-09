# JupiterBD Client Profile & Billing UI implementation plan

Status: design specification only; no production code or data changed.

## Goal
Implement the approved premium navy/white/purple client profile design, responsive on desktop/mobile, while preserving all existing client, billing and payment records.

## Navigation
Client profile tabs: Service Information; Network & Product Information; Personal Information; Generated & Updated Bills/Invoices; Received Bill History; Complaint History; Remarks History; Message History; Customer Change Log; Enable/Disable Log; Product & Service Sales Invoices.

## Billing workspace
Client identity sidebar; billing summary cards (monthly bill, due, next bill, expiry); primary actions Generate Manual Invoice, Edit Draft Invoice, Change Package, Adjustment, Re-generate where safely applicable; More menu for discount, extra charge, installments, waiver, cancellation, audit, PDF/CSV.
Invoice table: billing month, date, package, speed, base amount, discount, payable, status, actions, search, filters, pagination.
Responsive: mobile cards or horizontally scrollable table with accessible actions; no tiny desktop-scaled interface.

## Business rules
- Monthly invoices generated from each client's configured billing cycle; idempotent uniqueness for recurring invoice per client + period + billing type.
- One-off manual charges must not suppress regular monthly billing.
- Manual changes to one month's invoice do not alter future recurring price unless explicitly changing the subscription with an effective date.
- Never overwrite paid/posted invoice financial history. Use credit notes, reversal and auditable adjustments.
- Permission checks enforced server-side for view, create, edit draft, approve adjustment, void, export, and sensitive fields.
- All actions require actor, timestamp, before/after details, reason and audit trail.
- Existing customer code and PPPoE username remain separate unique fields; protect PPPoE credentials and NID.
- Payment approvals and transfers follow existing Daily Bill Collection permission workflow.

## Safe rollout
1. Inspect actual React Router route components, existing billing schema and APIs before editing.
2. Implement on this feature branch only; keep main and production untouched.
3. Add schema migrations only if required, additive and backward-compatible.
4. Run build, role-based authorization tests, billing-cycle/duplicate tests, responsive UI tests.
5. Prepare PR for review; do not merge/deploy without user approval.

## Reference
Approved mockup shown in ChatGPT conversation on 2026-11-10. The mockup contains illustrative data, not actual ERP financial data.
