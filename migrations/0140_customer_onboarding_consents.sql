-- Append-only e-KYC consent and signature records. Existing customer and KYC rows are untouched.
CREATE TABLE IF NOT EXISTS customer_onboarding_consents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  onboarding_type TEXT NOT NULL CHECK(onboarding_type IN ('home','corporate_sme')),
  consent_version TEXT NOT NULL,
  consent_text TEXT NOT NULL,
  accepted_at TEXT NOT NULL DEFAULT (datetime('now')),
  signature_object_key TEXT NOT NULL UNIQUE,
  signature_content_type TEXT NOT NULL CHECK(signature_content_type='image/webp'),
  signature_size_bytes INTEGER NOT NULL CHECK(signature_size_bytes>0 AND signature_size_bytes<=102400),
  otp_status TEXT NOT NULL DEFAULT 'not_configured' CHECK(otp_status='not_configured'),
  created_by_staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_onboarding_consents_customer
  ON customer_onboarding_consents(customer_id,created_at DESC,id DESC);
