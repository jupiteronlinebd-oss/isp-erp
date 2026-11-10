-- Additive public website connection-request intake; existing customer_requests untouched.
CREATE TABLE IF NOT EXISTS website_connection_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 request_number TEXT NOT NULL UNIQUE,
 applicant_name TEXT NOT NULL,
 phone TEXT NOT NULL,
 email TEXT,
 address TEXT NOT NULL,
 package_name TEXT,
 notes TEXT,
 latitude REAL,
 longitude REAL,
 gps_accuracy_m REAL,
 ip_address TEXT,
 user_agent TEXT,
 source TEXT NOT NULL DEFAULT 'jupiterbd.net',
 status TEXT NOT NULL DEFAULT 'pending',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_website_connection_requests_created ON website_connection_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_website_connection_requests_ip ON website_connection_requests(ip_address,created_at);
