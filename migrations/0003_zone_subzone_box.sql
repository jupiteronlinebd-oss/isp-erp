-- Location hierarchy: Zone -> Sub Zone -> Box.
-- Existing configuration records and customer records are preserved.
ALTER TABLE customers ADD COLUMN box_id INTEGER REFERENCES config_options(id);
CREATE INDEX IF NOT EXISTS idx_customers_box_id ON customers(box_id);
CREATE INDEX IF NOT EXISTS idx_config_options_parent_category ON config_options(category, parent_id);
