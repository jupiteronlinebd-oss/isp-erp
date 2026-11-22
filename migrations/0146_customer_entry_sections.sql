ALTER TABLE customer_entry_layout ADD COLUMN sections TEXT
  CHECK (sections IS NULL OR (json_valid(sections) AND json_type(sections) = 'array'));
