-- Isolated receipt evidence only. Never insert unverified SMS into the existing
-- unmatched-payment ledger or permit it to settle an invoice or enable a line.
CREATE TABLE IF NOT EXISTS payment_mfs_sms_evidence (
 tenant_id TEXT NOT NULL,
 receiver_id INTEGER NOT NULL REFERENCES payment_merchant_accounts(id) ON DELETE RESTRICT,
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 provider TEXT NOT NULL CHECK(provider IN ('mfs_sms_bkash','mfs_sms_nagad','mfs_sms_rocket','mfs_sms_upay')),
 event_id TEXT NOT NULL CHECK(length(event_id)=36),
 body_sha256 TEXT NOT NULL CHECK(length(body_sha256)=64 AND body_sha256 NOT GLOB '*[^a-f0-9]*'),
 transaction_id TEXT NOT NULL CHECK(length(transaction_id) BETWEEN 4 AND 80),
 amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 1 AND 10000000000),
 customer_reference TEXT NOT NULL CHECK(length(customer_reference)<=64),
 payer_suffix TEXT NOT NULL CHECK(length(payer_suffix)<=4),
 received_at_ms INTEGER NOT NULL CHECK(received_at_ms>=0),
 PRIMARY KEY(tenant_id,receiver_id,event_id),
 UNIQUE(tenant_id,environment,provider,transaction_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_mfs_evidence_received ON payment_mfs_sms_evidence(tenant_id,received_at_ms DESC);
