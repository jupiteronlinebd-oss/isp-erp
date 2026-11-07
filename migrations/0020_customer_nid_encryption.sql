ALTER TABLE customers ADD COLUMN nid_number_ciphertext TEXT;
CREATE INDEX IF NOT EXISTS idx_customers_nid_ciphertext_present ON customers(id) WHERE nid_number_ciphertext IS NOT NULL;

CREATE TABLE IF NOT EXISTS customer_nid_access_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  access_type TEXT NOT NULL CHECK (access_type IN ('masked_view','full_reveal')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_nid_access_logs_customer
  ON customer_nid_access_logs(customer_id, created_at);
