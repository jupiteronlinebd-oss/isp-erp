CREATE TABLE IF NOT EXISTS staff_password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK(channel IN ('email','mobile')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_staff_password_resets_staff ON staff_password_resets(staff_id, created_at);
CREATE TABLE IF NOT EXISTS staff_password_reset_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_staff_reset_attempts_identity ON staff_password_reset_attempts(identity_hash, created_at);
