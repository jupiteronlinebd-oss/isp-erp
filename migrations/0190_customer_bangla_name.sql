-- Optional Unicode name in existing per-client entry metadata. No customer row changes.
ALTER TABLE customer_entry_values ADD COLUMN name_bn TEXT;
