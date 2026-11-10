ALTER TABLE packages ADD COLUMN client_type_id INTEGER REFERENCES config_options(id);
ALTER TABLE packages ADD COLUMN bandwidth_allocation_mb INTEGER CHECK (bandwidth_allocation_mb IS NULL OR bandwidth_allocation_mb >= 0);
ALTER TABLE packages ADD COLUMN display_on_profile INTEGER NOT NULL DEFAULT 1 CHECK (display_on_profile IN (0,1));

CREATE TABLE IF NOT EXISTS vas_services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
  billing_cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly','one_time')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS package_vas_services (
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  vas_service_id INTEGER NOT NULL REFERENCES vas_services(id) ON DELETE RESTRICT,
  assignment_mode TEXT NOT NULL DEFAULT 'manual' CHECK (assignment_mode IN ('automatic','manual')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (package_id, vas_service_id)
);

CREATE INDEX IF NOT EXISTS idx_packages_client_type ON packages(client_type_id,is_active);
CREATE INDEX IF NOT EXISTS idx_package_vas_service ON package_vas_services(vas_service_id,package_id);
