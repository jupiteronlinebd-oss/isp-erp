# Secure administrator access — deployment notes

## Current administrator security baseline

- Application pages and API routes are protected by the Worker-level administrator session check.
- Sessions use a random opaque token stored in the Cloudflare KV binding.
- Session cookies are HttpOnly, Secure, SameSite=Strict, and expire after eight hours.
- Administrator passwords use PBKDF2-HMAC-SHA-256 with a per-password random 16-byte salt.
- The current Cloudflare Workers-compatible PBKDF2 work factor is 100,000 iterations. This is a compatibility workaround for the Workers Web Crypto limit, not the desired long-term production password-hashing target. Before real customer/financial production use, migrate to a stronger supported password-hashing implementation (prefer Argon2id or scrypt after runtime compatibility and load testing).
- Login attempts are throttled per hashed IP/email key for 15 minutes.
- State-changing authenticated requests require a same-origin Origin header.
- The current release is administrator-only. Non-admin staff roles are blocked until route-specific permissions are implemented.
- General/bulk SMS sending and online payment confirmation remain disabled. The separate e-KYC OTP endpoint requires an authenticated staff session, explicit Send OTP action, rate limits, HMAC-protected challenge storage and audit events.

## First-time administrator setup

1. In Cloudflare Dashboard, open **Workers & Pages → isp-erp → Settings → Variables and Secrets**.
2. Add a **Secret** named ADMIN_SETUP_TOKEN. Use a unique random value of at least 32 characters. Do not put this value in GitHub source code or send it in chat.
3. Open https://erp.jupiterbd.net/login and expand **First-time administrator setup**.
4. Enter the secret, administrator name, email, and a unique password. Use at least 14 characters.
5. After setup succeeds, sign in with that email and password. The setup endpoint closes after the first administrator has been created.

## Scheduled jobs — safe defaults

- Automatic customer suspension is disabled unless the D1 setting auto_suspend_enabled is explicitly set to the exact value true.
- Automatic data cleanup is disabled unless cleanup_enabled is explicitly set to the exact value true.
- Do not enable either setting until billing rules, grace periods, retention requirements, backups, and customer-notification policy have been reviewed.

## Database and payment safety

- The administrator migration is additive; it creates authentication tables and does not delete customer, invoice, payment, or network records.
- The deployment workflow applies pending D1 migrations before deploying the Worker.
- Online payment confirmation must remain disabled until bKash/Nagad server-to-server verification, callback signature checks, duplicate-event handling, and reconciliation are implemented.
- The general/bulk SMS endpoint remains disabled. e-KYC OTP can send only when the existing SMS gateway URL/key and a 32-character Worker secret named CUSTOMER_OTP_SECRET (or the existing NID_ENCRYPTION_KEY fallback) are configured; sending is capped at 3 per phone/hour, 30 per staff/hour and 15 per network address/hour. No OTP is sent by page load.

## Production readiness still required

This is not a production certification. Before onboarding real customers, complete an independent security review, verify backup/restore, test rate limits and session revocation, migrate to a stronger supported password hash, implement role-based permissions and customer self-care authentication, and run end-to-end billing and network integration tests.
