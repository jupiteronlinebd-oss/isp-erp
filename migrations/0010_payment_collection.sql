-- Additive payment collection metadata. Existing payment rows and invoice/customer data are preserved.
ALTER TABLE payments ADD COLUMN reference TEXT;
ALTER TABLE payments ADD COLUMN notes TEXT;
ALTER TABLE payments ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'completed';
ALTER TABLE payments ADD COLUMN received_by INTEGER;
ALTER TABLE payments ADD COLUMN approved_by INTEGER;
ALTER TABLE payments ADD COLUMN approved_at TEXT;

CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
CREATE INDEX IF NOT EXISTS idx_payments_invoice_date ON payments(invoice_id, payment_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_reference_unique
  ON payments(reference) WHERE reference IS NOT NULL AND trim(reference) <> '';
