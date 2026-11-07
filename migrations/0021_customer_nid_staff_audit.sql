CREATE TABLE IF NOT EXISTS customer_nid_staff_access_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  access_type TEXT NOT NULL CHECK (access_type IN ('staff_view','staff_document')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_nid_staff_access_customer
  ON customer_nid_staff_access_logs(customer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_customer_nid_staff_access_staff
  ON customer_nid_staff_access_logs(staff_id, created_at);
