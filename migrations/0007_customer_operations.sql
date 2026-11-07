CREATE TABLE IF NOT EXISTS customer_change_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 request_number TEXT NOT NULL UNIQUE,
 customer_id INTEGER NOT NULL,
 request_type TEXT NOT NULL CHECK(request_type IN ('package_change','relocation','service_change','disconnection')),
 current_package_id INTEGER,
 requested_package_id INTEGER,
 details TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','completed')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_change_requests_customer ON customer_change_requests(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_change_requests_status ON customer_change_requests(status,created_at DESC);
CREATE TABLE IF NOT EXISTS customer_schedules (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 schedule_number TEXT NOT NULL UNIQUE,
 customer_id INTEGER NOT NULL,
 request_id INTEGER,
 assigned_staff_id INTEGER,
 purpose TEXT NOT NULL CHECK(purpose IN ('installation','maintenance','complaint_visit','relocation','other')),
 scheduled_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','completed','cancelled')),
 notes TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_schedules_time ON customer_schedules(scheduled_at,status);
CREATE INDEX IF NOT EXISTS idx_customer_schedules_customer ON customer_schedules(customer_id,scheduled_at DESC);
