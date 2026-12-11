-- Additive metadata for the two parts of one issued invoice. No invoice writes.
CREATE TABLE IF NOT EXISTS activation_invoice_combined (
  invoice_id INTEGER PRIMARY KEY REFERENCES activation_invoice_coverage(invoice_id) ON DELETE RESTRICT,
  partial_end TEXT NOT NULL,
  partial_poisha INTEGER NOT NULL CHECK (partial_poisha>0),
  full_poisha INTEGER NOT NULL CHECK (full_poisha>0)
);
CREATE TRIGGER IF NOT EXISTS activation_invoice_combined_valid_insert
BEFORE INSERT ON activation_invoice_combined
WHEN NOT EXISTS (
  SELECT 1 FROM activation_invoice_coverage c JOIN invoices i ON i.id=c.invoice_id
  WHERE c.invoice_id=NEW.invoice_id AND c.start_date<=NEW.partial_end AND NEW.partial_end<c.end_date
    AND NEW.partial_poisha+NEW.full_poisha=CAST(round(i.amount*100) AS INTEGER)
)
BEGIN
  SELECT RAISE(ABORT,'invalid combined invoice breakdown');
END;
