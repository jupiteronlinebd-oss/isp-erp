CREATE TABLE staff_self_profiles (
  staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
  first_name TEXT NOT NULL, last_name TEXT NOT NULL DEFAULT '',
  birth_date TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT ''
);
CREATE TABLE staff_contact_changes (
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK(channel IN ('email','mobile')), destination TEXT NOT NULL,
  nonce TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(staff_id,channel)
);
INSERT OR IGNORE INTO permissions(permission_key,module,action,description)
VALUES('settings.appearance.manage','settings','manage_appearance','Customize ERP menu and form colors');
