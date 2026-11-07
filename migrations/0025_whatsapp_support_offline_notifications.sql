-- Notification defaults and durable delivery queue for support and connection events.
-- Provider credentials are intentionally NOT stored in D1; use Cloudflare Worker Secrets.

CREATE TABLE IF NOT EXISTS notification_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  whatsapp_enabled INTEGER NOT NULL DEFAULT 1 CHECK (whatsapp_enabled IN (0,1)),
  sms_enabled INTEGER NOT NULL DEFAULT 0 CHECK (sms_enabled IN (0,1)),
  whatsapp_group_enabled INTEGER NOT NULL DEFAULT 1 CHECK (whatsapp_group_enabled IN (0,1)),
  offline_alert_enabled INTEGER NOT NULL DEFAULT 1 CHECK (offline_alert_enabled IN (0,1)),
  offline_threshold_minutes INTEGER NOT NULL DEFAULT 60 CHECK (offline_threshold_minutes >= 60 AND offline_threshold_minutes <= 10080),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO notification_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL CHECK (event_type IN ('ticket_created','ticket_solved','customer_offline')),
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('customer','staff','group')),
  recipient_ref TEXT,
  recipient_phone TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','sms')),
  message_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','sent','failed','skipped')),
  provider_message_id TEXT,
  error_message TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notification_outbox_pending
  ON notification_outbox(status, next_attempt_at, id);

CREATE TABLE IF NOT EXISTS customer_connection_state (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  connection_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (connection_status IN ('online','offline','unknown')),
  status_source TEXT NOT NULL DEFAULT 'unconfigured'
    CHECK (status_source IN ('radius','mikrotik','olt','agent','manual','unconfigured')),
  offline_since TEXT,
  last_online_at TEXT,
  last_checked_at TEXT,
  last_session_id TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_connection_state_offline
  ON customer_connection_state(connection_status, offline_since);

CREATE TABLE IF NOT EXISTS customer_notification_consent (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  whatsapp_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (whatsapp_opt_in IN (0,1)),
  sms_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (sms_opt_in IN (0,1)),
  opted_in_at TEXT,
  opted_out_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
