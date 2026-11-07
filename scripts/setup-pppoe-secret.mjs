// Run after deploying the migration file: npx wrangler d1 execute isp-erp-db --remote --file=migrations/0017_pppoe_secret_encryption.sql
// Configure key separately with: npx wrangler secret put PPPOE_ENCRYPTION_KEY
// Generate a key with: openssl rand -base64 32
console.log("Apply migrations/0017_pppoe_secret_encryption.sql, then set PPPOE_ENCRYPTION_KEY in Cloudflare Workers secrets.");
