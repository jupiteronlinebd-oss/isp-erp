-- Link configuration entries to operational records without deleting existing data.
ALTER TABLE config_options ADD COLUMN operational_id INTEGER;
ALTER TABLE config_options ADD COLUMN speed_mbps INTEGER;
ALTER TABLE config_options ADD COLUMN price REAL;
ALTER TABLE config_options ADD COLUMN duration_days INTEGER;
UPDATE config_options
SET operational_id = (
  SELECT z.id FROM zones z
  WHERE z.name = config_options.name
  ORDER BY z.id LIMIT 1
)
WHERE category = 'zone' AND operational_id IS NULL;
UPDATE config_options
SET operational_id = (
  SELECT p.id FROM packages p
  WHERE p.name = config_options.name
  ORDER BY p.id LIMIT 1
),
speed_mbps = (
  SELECT p.speed_mbps FROM packages p
  WHERE p.name = config_options.name
  ORDER BY p.id LIMIT 1
),
price = (
  SELECT p.price FROM packages p
  WHERE p.name = config_options.name
  ORDER BY p.id LIMIT 1
),
duration_days = (
  SELECT p.duration_days FROM packages p
  WHERE p.name = config_options.name
  ORDER BY p.id LIMIT 1
)
WHERE category = 'package' AND operational_id IS NULL;
