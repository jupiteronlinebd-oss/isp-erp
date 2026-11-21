-- Customer-consented location update history.
-- Customer-facing writes must remain disabled until a verified customer portal session
-- binds the authenticated principal to exactly one customers.id.
CREATE TABLE IF NOT EXISTS customer_location_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  latitude REAL NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude REAL NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  accuracy_meters REAL CHECK (accuracy_meters IS NULL OR (accuracy_meters >= 0 AND accuracy_meters <= 100000)),
  source TEXT NOT NULL DEFAULT 'customer_gps' CHECK (source IN ('customer_gps','customer_manual_pin','staff_update')),
  device_label TEXT,
  consent_version TEXT NOT NULL,
  consented_at TEXT NOT NULL DEFAULT (datetime('now')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('customer','staff')),
  actor_staff_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_customer_location_history_customer_created
  ON customer_location_history(customer_id, created_at DESC, id DESC);
