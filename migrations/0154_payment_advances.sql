-- Store advance separately from the amount applied to the invoice.
ALTER TABLE payments ADD COLUMN advance_amount REAL NOT NULL DEFAULT 0 CHECK (advance_amount >= 0);
