-- Dormant scheduled SMS receipt correlation; apply only to a reviewed test database.
-- Existing rows remain unchanged; NULL means no confirmed receipt fingerprint.
-- Provider-scoped hashes are unique per tenant, never raw IDs or provider payloads.
ALTER TABLE scheduled_custom_sms ADD COLUMN provider_receipt_fingerprint TEXT
  CHECK(provider_receipt_fingerprint IS NULL OR
    (length(provider_receipt_fingerprint)=64 AND provider_receipt_fingerprint NOT GLOB '*[^0-9a-f]*'));
CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_custom_sms_receipt
  ON scheduled_custom_sms(tenant_id,provider_receipt_fingerprint)
  WHERE provider_receipt_fingerprint IS NOT NULL;
