ALTER TABLE customers ADD COLUMN nid_number_ciphertext TEXT;
CREATE INDEX IF NOT EXISTS idx_customers_nid_ciphertext_present ON customers(id) WHERE nid_number_ciphertext IS NOT NULL;
