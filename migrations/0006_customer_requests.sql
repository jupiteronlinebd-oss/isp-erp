CREATE TABLE IF NOT EXISTS customer_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 request_number TEXT NOT NULL UNIQUE,
 applicant_name TEXT NOT NULL,
 phone TEXT NOT NULL,
 email TEXT,
 address TEXT,
 requested_package_id INTEGER,
 request_type TEXT NOT NULL DEFAULT 'new_connection' CHECK(request_type IN ('new_connection','change_package','relocation','disconnection','other')),
 notes TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','converted')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_requests_status_created ON customer_requests(status,created_at DESC);
