# JupiterBD ISP ERP — Security Audit (initial)

Audit baseline: `main` commit `5374e0dead0e9ee423fd6ebf7a6c4d40f7254932`
Prepared on: `security-audit-fixes`
Scope: read-only source inspection. No production data, secrets, or live endpoints were accessed.

## Critical findings

1. **No working authentication/session foundation is present in the inspected routes.**
   - `app/routes/api.login.tsx` deliberately returns HTTP 503.
   - No shared session/authentication middleware or helper was found in the inspected project tree.
   - Until a secure login and session layer exists, sensitive APIs must remain fail-closed.

2. **Customer password change is not safely authorized.**
   - `app/routes/api.change-password.tsx` accepts a caller-supplied `customer_id`.
   - The caller can submit `changed_by`; non-customer values bypass the old-password check.
   - Passwords use SHA-256 with a hard-coded salt, which is not a password hashing scheme.
   - Replace with a modern password KDF supported by the runtime (prefer PBKDF2 with a per-password random salt and strong iteration count if no vetted Argon2/bcrypt implementation is available), derive customer identity from the authenticated session, and enforce CSRF/origin protections for cookie sessions.

3. **Customer package changes are unauthenticated.**
   - `app/routes/api.change-package.tsx` accepts caller-supplied customer/package IDs and updates billing fields.
   - Require an authenticated customer session for self-service changes or an authorized staff role for administrative changes; validate allowed transition and audit actor server-side.

4. **Order endpoints are unauthenticated.**
   - `app/routes/api.orders.tsx` reads customer orders and creates orders from caller-supplied fields.
   - `app/routes/api.orders-history.tsx` exposes orders, invoices, and payments by caller-supplied customer ID.
   - Require role/ownership checks; validate amounts, quantity, discounts, payment status, and staff identity server-side.

5. **Customer map data is unauthenticated.**
   - `app/routes/api.map-customers.tsx` exposes customer location and contact data and accepts location writes.
   - Restrict reads to authorized staff roles; validate coordinates and audit updates.

6. **Dashboard statistics are unauthenticated.**
   - `app/routes/api.dashboard.tsx` returns aggregate operational data without an observed auth check.
   - The root loader in `app/root.tsx` also reads dashboard stats. Gate both behind staff authorization or expose only intentionally public, non-sensitive values.

7. **Other previously inspected routes require the same review/gating.**
   - `api.network-topology`, `api.map-devices`, `api.olt-pons`, `api.olt-pon-power`, `api.sms-logs`, `api.profile`, `api.tickets`, and `api.zones` had no visible authorization guard in the inspected code.
   - `api.sms-send` and `api.pay` currently fail closed with HTTP 503; keep them disabled until staff authorization and verified provider callbacks are implemented.

## Positive controls observed

- `api.customers.tsx` and `api.invoices.tsx` currently fail closed with HTTP 503 pending access control.
- `api.sms-send.tsx` currently fails closed with HTTP 503.
- `api.pay.tsx` currently fails closed with HTTP 503 pending gateway verification.
- `getCustomersPaginated` clamps page/page-size inputs and defaults to 20 records.

## Recommended implementation sequence

1. Implement a shared, signed, HttpOnly, Secure, SameSite session cookie; rotate session IDs on login and invalidate on logout/password change.
2. Implement password hashing with a per-user random salt and a modern KDF; migrate existing hashes safely and force resets where needed.
3. Add shared `requireUser`, `requireStaff`, and `requireRole` guards; never accept identity/role from request JSON or query parameters.
4. Apply ownership/role checks to every loader and action, including the root loader and dashboard.
5. Add CSRF protection for cookie-authenticated mutations, strict input validation, rate limits on login/password reset, and audit logging.
6. Keep payment and SMS operations disabled until provider signatures, idempotency, staff authorization, and secrets handling are verified.
7. Run tests/build on this branch, then open a draft PR for review. Do not merge or deploy automatically.

## Important limitations

This is an initial source-level audit, not a penetration test or a complete review. No live production requests were sent. Findings must be revalidated against the latest branch before remediation.