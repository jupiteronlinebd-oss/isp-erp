-- Optional descriptive references on a single payment. They do not affect invoices.
ALTER TABLE payments ADD COLUMN referenced_months_json TEXT
  CHECK (referenced_months_json IS NULL OR CASE WHEN json_valid(referenced_months_json)
    THEN json_type(referenced_months_json) = 'array' AND json_array_length(referenced_months_json) BETWEEN 1 AND 12
    ELSE 0 END);
