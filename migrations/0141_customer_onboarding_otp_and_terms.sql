-- Additive e-KYC phone verification and versioned ISP service terms.
-- Existing customers, invoices, payments, consent records, and files are untouched.
CREATE TABLE IF NOT EXISTS customer_service_terms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 40 AND 12000),
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  created_by_staff_id INTEGER REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_service_terms_one_active
  ON customer_service_terms(active) WHERE active=1;

CREATE TABLE IF NOT EXISTS customer_onboarding_otp_challenges (
  challenge_id TEXT PRIMARY KEY,
  phone_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  otp_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','verified','reserved','consumed','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 5),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  otp_expires_at TEXT NOT NULL,
  verified_at TEXT,
  reserved_at TEXT,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_customer_onboarding_otp_phone_created
  ON customer_onboarding_otp_challenges(phone_hash,created_at);
CREATE INDEX IF NOT EXISTS idx_customer_onboarding_otp_staff_created
  ON customer_onboarding_otp_challenges(staff_id,created_at);
CREATE INDEX IF NOT EXISTS idx_customer_onboarding_otp_ip_created
  ON customer_onboarding_otp_challenges(ip_hash,created_at);

CREATE TABLE IF NOT EXISTS customer_onboarding_phone_verifications (
  consent_id INTEGER PRIMARY KEY REFERENCES customer_onboarding_consents(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  challenge_id TEXT NOT NULL UNIQUE REFERENCES customer_onboarding_otp_challenges(challenge_id),
  phone_hash TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_onboarding_phone_verifications_customer
  ON customer_onboarding_phone_verifications(customer_id,verified_at DESC);
