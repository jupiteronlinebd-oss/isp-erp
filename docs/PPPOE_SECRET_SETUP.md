# PPPoE Secret setup

1. Generate a dedicated 256-bit encryption key locally:

   `openssl rand -base64 32`

2. Apply the additive D1 migration once:

   `npx wrangler d1 execute isp-erp-db --remote --file=migrations/0017_pppoe_secret_encryption.sql`

3. Add the generated value as a Cloudflare Worker secret (do not commit it):

   `npx wrangler secret put PPPOE_ENCRYPTION_KEY`

4. Deploy the Worker after the migration and secret are configured.

The application uses AES-256-GCM with a fresh 96-bit IV for each saved secret. Ciphertext is stored in `customers.pppoe_secret_ciphertext`. The form never preloads or returns an existing secret; on edit, leaving the field blank preserves the stored ciphertext. Secret changes create a separate audit entry and never put the plaintext into the audit log.

**Important:** Back up the encryption key in an approved secrets vault. Losing it makes stored PPPoE secrets unrecoverable. Do not use a production key in local development or share it in chat, GitHub, screenshots, or support tickets.
