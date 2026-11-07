# Customer Portal authentication and NID privacy

## Implemented foundation (feature branch)

- Client sign-in uses the unique Customer Code and a password; PPPoE username is not used as the account identifier.
- Customer credentials are stored separately in `customer_portal_auth`; the legacy `portal_password` column is not read.
- Passwords use the existing PBKDF2-HMAC-SHA-256 password utility with a random per-password salt.
- Client sessions use a separate opaque KV token and a dedicated HttpOnly, Secure, SameSite=Strict cookie. Staff sessions and client sessions are not interchangeable.
- Client sessions expire after eight hours and are checked against the active customer and enabled portal-credential record on every protected request.
- Login attempts are throttled by hashed IP and Customer Code.
- Password reset invalidates the customer's existing portal sessions.
- Only staff with `customers.portal.manage` can provision/reset a customer's portal password. The migration grants this permission initially only to Admin and Super Admin; additional roles must be explicitly granted it.
- The client portal currently shows only the authenticated account name and Customer Code.

## Provision a customer portal password

After migration 0019 is applied, an authorized staff session can POST JSON to `/api/client-portal/credentials`:

```json
{ "customerId": 123, "password": "use-a-unique-password-at-least-12-chars" }
```

Do not send passwords through chat, email, or an untrusted channel. Deliver the initial password to the verified customer using an approved secure process and require a customer password-change flow before broad rollout.

## NID remains disabled for clients

Do not add a client NID endpoint or display NID in the client portal yet. The existing customer record contains a plain-text `nid_number` field, and the uploaded NID image is stored in the private customer-document bucket. Before client NID access is enabled:

1. Design and apply a dedicated encryption-at-rest migration for existing and new NID values, using a Cloudflare Worker secret for the encryption key and authenticated encryption (AES-GCM).
2. Verify and retain a tested backup before migrating existing NID values; never overwrite or discard source values until verification succeeds.
3. Keep the existing staff-only document endpoint protected and add an explicit staff permission plus audit logging for NID viewing.
4. Add a client NID endpoint that derives customer ID only from the verified client session. It must not accept a customer ID from URL, query string, or request body.
5. Return only the authenticated customer's NID; default to masked output and require recent re-authentication before revealing the full value.
6. Test cross-account access attempts, guessed IDs, API parameter tampering, disabled accounts, session expiry, password reset, and cache behavior.

The portal authentication work is not a production security certification. Run the CI build and review the deployment/migration result before merging or deploying.
