-- Additive migration: preserves all existing invoices, payments and client records.
-- Existing installations retain fixed-date behavior until an authorized mode change.
ALTER TABLE monthly_billing_settings ADD COLUMN invoice_generation_mode TEXT NOT NULL DEFAULT 'monthly_fixed_date' CHECK (invoice_generation_mode IN ('monthly_fixed_date','client_billing_date'));
ALTER TABLE customers ADD COLUMN invoice_billing_day INTEGER CHECK (invoice_billing_day BETWEEN 1 AND 31);
CREATE INDEX IF NOT EXISTS idx_customers_invoice_billing_day ON customers(invoice_billing_day, status);
-- NULL client billing days are intentionally excluded from per-client generation.
-- They must be explicitly configured; do not infer from unrelated expiry dates.
