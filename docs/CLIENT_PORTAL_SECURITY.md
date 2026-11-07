# Customer Portal authentication and NID privacy

## Customer Portal authentication

- Client signs in with unique Customer Code + password. PPPoE username is not used as a portal identity.
- Password hashes are stored separately in `customer_portal_auth` using the existing PBKDF2-HMAC-SHA-256 helper and per-password random salt.
- Client sessions use opaque KV tokens and a separate HttpOnly, Secure, SameSite=Strict cookie. Staff and client sessions are not interchangeable.
- Client sessions expire after eight hours and are checked against the active customer and enabled portal credential on every protected request.
- Login and NID re-verification attempts are throttled.
- Password reset revokes all sessions for that customer.
- Staff portal credential provisioning requires `customers.portal.manage`, initially granted only to Admin and Super Admin.
- NID is never exposed from a client-supplied customer ID. The client NID endpoint derives the customer ID only from the authenticated client session.

## NID encryption and access rules

- New NID numbers are encrypted with AES-256-GCM before database insertion; the plaintext `nid_number` field is left NULL for new records.
- Existing NID values are backfilled by `scripts/migrate-customer-nid-encryption.mjs`, which writes authenticated ciphertext and clears plaintext only after encryption.
- Ciphertext format is versioned (`v1`) and uses a fresh random 96-bit IV per value plus fixed AAD.
- The encryption key is a 32-byte random key encoded as 64 hex characters. Never commit it or put it in source code.
- Client portal displays a masked NID by default. Full NID requires re-entering the current portal password; repeated verification attempts are rate-limited and each full reveal is audited in `customer_nid_access_logs`.
- Staff NID viewing and NID document downloads require `customers.nid.view`, initially granted only to Admin and Super Admin. Other staff see a masked NID in the profile. Authorized staff profile views and NID document access are recorded separately in `customer_nid_staff_access_logs` with the staff and customer IDs.
- The NID endpoint accepts no customer ID parameter, so changing a URL or request body cannot switch the account whose NID is read.
- Responses use `Cache-Control: no-store`.

## Required deployment setup — do not skip

Before merging/deploying the NID encryption migration:

1. Take a fresh D1 backup and verify that it can be restored. Do not rely only on the automatic migration.
2. Generate a strong key locally: `openssl rand -hex 32`. Keep the output private.
3. Add the exact same value as a GitHub Actions repository secret named `NID_ENCRYPTION_KEY`. The deployment workflow uses it to encrypt existing production NID values.
4. Add the same value as a Cloudflare Worker secret named `NID_ENCRYPTION_KEY` for the `isp-erp` Worker (Worker Settings → Variables and Secrets → Add secret). This is what the running application uses to encrypt/decrypt NID.
5. Do not merge until both secrets are set and the backup is verified. If the GitHub secret is missing or malformed, the backfill step fails before Worker deployment. If the Worker secret is missing, NID reads/writes fail closed.
6. After deployment, verify that the migration reports zero non-empty plaintext NID values, test a new customer NID, test masked and full client view, and test a second customer's ID tampering attempt. Keep the backup until all checks pass.

Do not rotate `NID_ENCRYPTION_KEY` without first re-encrypting every stored NID with a planned key-rotation migration. Losing the key makes encrypted NID values unrecoverable.

## Provision a customer portal password

After migration 0019 is applied, an authorized staff session can POST JSON to `/api/client-portal/credentials`:

```json
{ "customerId": 123, "password": "use-a-unique-password-at-least-12-chars" }
```

Do not send passwords through chat, email, or an untrusted channel. Deliver the initial password to the verified customer using an approved secure process.

## Release status

This branch contains the authentication and NID privacy implementation. It is not production-ready until the CI build passes, the D1 backup is verified, both NID encryption secrets are configured, and the deployment verification tests are completed. Do not expose NID in any other client-facing endpoint.


## Customer login location audit
- Every Customer Portal login requires a fresh browser geolocation fix. Denied or unavailable location blocks login.
- The login event records customer identity, Cloudflare-observed client IP, user agent, latitude, longitude, accuracy and timestamp in the shared security activity view.
- Login GPS is not used as a substitute for staff attendance.
