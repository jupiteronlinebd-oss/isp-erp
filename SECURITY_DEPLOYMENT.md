# Secure administrator access — deployment notes

## What this change does

- Protects all application pages and API routes behind an administrator session.
- Uses an opaque random session token stored in the existing Cloudflare KV binding.
- Uses HttpOnly, Secure, SameSite=Strict cookies with an eight-hour expiry.
- Hashes administrator passwords with PBKDF2-HMAC-SHA-256, a per-password random salt, and 210,000 iterations.
- Adds login throttling and same-origin checks for state-changing requests.
- Restricts the current release to active users whose staff role is \`admin\`. Other staff roles remain blocked until route-specific permissions are implemented.
- Leaves SMS sending and payment confirmation disabled.

## First-time setup required after deployment

1. In Cloudflare Dashboard, open **Workers & Pages → isp-erp → Settings → Variables and Secrets**.
2. Add a **Secret** named \`ADMIN_SETUP_TOKEN\`. Use a unique random value of at least 32 characters. Do not put this value in GitHub source code or send it in chat.
3. Open the ERP \`/login\` page and expand **First-time administrator setup**.
4. Enter the secret, administrator name, email, and a unique password of at least 14 characters.
5. After the one-time setup succeeds, sign in with that email and password. The setup endpoint permanently closes after the first administrator is created.

The migration is additive: it creates only \`staff_auth\` and \`auth_bootstrap\`; it does not alter or delete customer, invoice, payment, or network records. The GitHub Actions deployment workflow applies pending D1 migrations before deploying the Worker.

## Current scope / follow-up

This is an administrator-only security baseline. Fine-grained staff roles, customer self-care authentication, password reset, and provider-verified bKash/Nagad callbacks require separate implementation. The old customer password-change endpoint remains disabled. Do not enable payment or SMS operations until their authorization and provider verification are completed.
