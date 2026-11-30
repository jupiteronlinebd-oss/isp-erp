-- Tenant D1 binding is the data boundary; one operation per initiating staff member.
CREATE TABLE IF NOT EXISTS btrc_upstream_import_receipts (
  staff_id INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  imported_rows INTEGER NOT NULL CHECK (imported_rows >= 0),
  invalid_rows INTEGER NOT NULL CHECK (invalid_rows >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (staff_id, operation_id)
);
