-- Additive customer portal notices and ticket conversations only.
-- Existing customer, billing, payment, router, RADIUS and ticket rows are untouched.
CREATE TABLE IF NOT EXISTS customer_portal_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 4000),
  severity TEXT NOT NULL DEFAULT 'info' CHECK(severity IN ('info','warning','critical')),
  scope_type TEXT NOT NULL DEFAULT 'global' CHECK(scope_type IN ('global','zone','sub-zone','box')),
  scope_id INTEGER,
  starts_at TEXT,
  ends_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_by_staff_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((scope_type='global' AND scope_id IS NULL) OR (scope_type<>'global' AND scope_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_customer_portal_announcements_active_window
  ON customer_portal_announcements(is_active, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_customer_portal_announcements_scope
  ON customer_portal_announcements(scope_type, scope_id, is_active);

CREATE TABLE IF NOT EXISTS customer_ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  sender_type TEXT NOT NULL CHECK(sender_type IN ('customer','staff')),
  sender_staff_id INTEGER,
  sender_name TEXT NOT NULL CHECK(length(trim(sender_name)) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((sender_type='customer' AND sender_staff_id IS NULL) OR (sender_type='staff' AND sender_staff_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_customer_ticket_messages_ticket
  ON customer_ticket_messages(ticket_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_customer_ticket_messages_customer
  ON customer_ticket_messages(customer_id, created_at, id);
