CREATE TABLE IF NOT EXISTS config_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  code TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  parent_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(category, name)
);
CREATE INDEX IF NOT EXISTS idx_config_options_category_status ON config_options(category, status);
CREATE INDEX IF NOT EXISTS idx_config_options_parent ON config_options(parent_id);
