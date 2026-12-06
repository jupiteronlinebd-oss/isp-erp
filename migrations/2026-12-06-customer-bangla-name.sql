-- Add an optional structured value outside the D1 column-constrained customers table.
-- Do not rewrite legacy custom field values, existing names, or document records.
ALTER TABLE customer_entry_values ADD COLUMN name_bn TEXT;
