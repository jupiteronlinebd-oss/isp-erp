
-- Apply to the dedicated issuer ERP DB only, after backup and staging.
-- Immutable evidence bridge, not a parallel customer invoice/payment ledger.
-- Cross-DB recovery replays identical evidence; never reserve an unverified SMS.
CREATE TABLE IF NOT EXISTS saas_verified_paybill_outbox (
 normalized_reference TEXT PRIMARY KEY NOT NULL CHECK(length(normalized_reference) BETWEEN 4 AND 100),
 transaction_id TEXT NOT NULL CHECK(normalized_reference=lower(trim(transaction_id))),
 receipt_id TEXT NOT NULL UNIQUE CHECK(length(receipt_id)=36),
 order_code TEXT NOT NULL UNIQUE CHECK(length(order_code)=37),
 issuer_tenant_id TEXT NOT NULL,
 tenant_id TEXT NOT NULL,
 invoice_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('bkash','nagad')),
 merchant_account_id INTEGER NOT NULL REFERENCES payment_merchant_accounts(id) ON DELETE RESTRICT,
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 1 AND 10000000000),
 currency TEXT NOT NULL CHECK(currency='BDT'),
 evidence_kind TEXT NOT NULL CHECK(evidence_kind IN ('live_verified','callback_authenticated')),
 paid_at_ms INTEGER NOT NULL CHECK(typeof(paid_at_ms)='integer' AND paid_at_ms>0),
 previous_valid_until_ms INTEGER,
 valid_until_ms INTEGER NOT NULL CHECK(typeof(valid_until_ms)='integer' AND valid_until_ms>paid_at_ms AND valid_until_ms<=8640000000000000 AND (previous_valid_until_ms IS NULL OR valid_until_ms>previous_valid_until_ms)),
 UNIQUE(issuer_tenant_id,tenant_id,invoice_id)
);
CREATE TRIGGER IF NOT EXISTS saas_paybill_outbox_no_update BEFORE UPDATE ON saas_verified_paybill_outbox BEGIN SELECT RAISE(ABORT,'verified receipt evidence immutable'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_outbox_no_delete BEFORE DELETE ON saas_verified_paybill_outbox BEGIN SELECT RAISE(ABORT,'verified receipt evidence immutable'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_outbox_reference_guard BEFORE INSERT ON saas_verified_paybill_outbox
WHEN EXISTS(SELECT 1 FROM payment_reference_registry WHERE normalized_reference=NEW.normalized_reference)
 OR EXISTS(SELECT 1 FROM payments WHERE lower(trim(transaction_id))=NEW.normalized_reference OR lower(trim(reference))=NEW.normalized_reference)
 OR EXISTS(SELECT 1 FROM unmatched_payments WHERE lower(trim(transaction_reference))=NEW.normalized_reference)
 OR EXISTS(SELECT 1 FROM payment_checkout_attempts WHERE lower(trim(provider_transaction_id))=NEW.normalized_reference)
BEGIN SELECT RAISE(ABORT,'reference already used in existing payment engine'); END;
-- Existing canonical paths continue to use their own registry and ledgers.
-- A commercial reference cannot subsequently be posted as an ISP receipt.
CREATE TRIGGER IF NOT EXISTS saas_paybill_registry_insert_guard BEFORE INSERT ON payment_reference_registry
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference=lower(trim(NEW.normalized_reference)))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_registry_update_guard BEFORE UPDATE OF normalized_reference ON payment_reference_registry
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference=lower(trim(NEW.normalized_reference)))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_payment_insert_guard BEFORE INSERT ON payments
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference IN (lower(trim(NEW.transaction_id)),lower(trim(NEW.reference))))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_payment_update_guard BEFORE UPDATE OF transaction_id,reference ON payments
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference IN (lower(trim(NEW.transaction_id)),lower(trim(NEW.reference))))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_unmatched_insert_guard BEFORE INSERT ON unmatched_payments
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference=lower(trim(NEW.transaction_reference)))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_unmatched_update_guard BEFORE UPDATE OF transaction_reference ON unmatched_payments
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference=lower(trim(NEW.transaction_reference)))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_checkout_insert_guard BEFORE INSERT ON payment_checkout_attempts
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference=lower(trim(NEW.provider_transaction_id)))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_checkout_update_guard BEFORE UPDATE OF provider_transaction_id ON payment_checkout_attempts
WHEN EXISTS(SELECT 1 FROM saas_verified_paybill_outbox WHERE normalized_reference=lower(trim(NEW.provider_transaction_id)))
BEGIN SELECT RAISE(ABORT,'reference reserved by commercial payment'); END;
