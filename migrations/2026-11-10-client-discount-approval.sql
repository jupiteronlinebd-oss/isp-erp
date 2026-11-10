-- Client discount requests: additive schema; do not alter issued invoices or existing customers.
CREATE TABLE IF NOT EXISTS client_discount_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id INTEGER NOT NULL,
 discount_kind TEXT NOT NULL CHECK(discount_kind IN ('fixed','percent')),
 discount_scope TEXT NOT NULL CHECK(discount_scope IN ('one_time','recurring')),
 discount_value REAL NOT NULL CHECK(discount_value > 0),
 reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
 effective_from TEXT,
 effective_until TEXT,
 requested_by INTEGER NOT NULL,
 requested_at TEXT NOT NULL DEFAULT (datetime('now')),
 reviewed_by INTEGER,
 reviewed_at TEXT,
 review_note TEXT,
 CHECK(discount_kind <> 'percent' OR discount_value <= 100),
 CHECK(effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from)
);
CREATE INDEX IF NOT EXISTS idx_client_discount_customer_status ON client_discount_requests(customer_id,status);
CREATE TABLE IF NOT EXISTS client_discount_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 request_id INTEGER NOT NULL,
 actor_id INTEGER NOT NULL,
 action TEXT NOT NULL,
 details TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_client_discount_audit_request ON client_discount_audit(request_id,created_at);
