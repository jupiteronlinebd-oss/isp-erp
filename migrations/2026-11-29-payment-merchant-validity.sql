-- Additive UTC validity windows; legacy rows are not silently activated.
ALTER TABLE payment_merchant_accounts ADD COLUMN activation_at_ms INTEGER;
ALTER TABLE payment_merchant_accounts ADD COLUMN expiry_at_ms INTEGER;
