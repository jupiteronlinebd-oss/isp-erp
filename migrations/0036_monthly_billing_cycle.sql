-- Monthly invoice generation is idempotent per customer and billing period.
ALTER TABLE invoices ADD COLUMN billing_period TEXT;
ALTER TABLE invoices ADD COLUMN billing_run_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_customer_billing_period
  ON invoices(customer_id, billing_period)
  WHERE billing_period IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_billing_period
  ON invoices(billing_period, status);

CREATE TABLE IF NOT EXISTS invoice_generation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL UNIQUE,
  billing_period TEXT NOT NULL,
  due_date TEXT NOT NULL,
  initiated_by INTEGER,
  initiated_by_name TEXT NOT NULL,
  initiated_by_email TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  invoice_count INTEGER NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  sms_requested INTEGER NOT NULL DEFAULT 0,
  email_requested INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invoice_generation_runs_period
  ON invoice_generation_runs(billing_period, created_at DESC);

CREATE TABLE IF NOT EXISTS monthly_billing_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  billing_day INTEGER NOT NULL DEFAULT 1 CHECK (billing_day BETWEEN 1 AND 28),
  billing_hour INTEGER NOT NULL DEFAULT 8 CHECK (billing_hour BETWEEN 0 AND 23),
  billing_minute INTEGER NOT NULL DEFAULT 0 CHECK (billing_minute BETWEEN 0 AND 55 AND billing_minute % 5 = 0),
  due_day INTEGER NOT NULL DEFAULT 10 CHECK (due_day BETWEEN 1 AND 28),
  notify_sms INTEGER NOT NULL DEFAULT 0 CHECK (notify_sms IN (0,1)),
  notify_email INTEGER NOT NULL DEFAULT 0 CHECK (notify_email IN (0,1)),
  updated_by INTEGER,
  updated_by_name TEXT NOT NULL DEFAULT 'System',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO monthly_billing_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS invoice_notification_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('sms','email')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','not_configured')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (invoice_id, channel)
);
CREATE INDEX IF NOT EXISTS idx_invoice_notification_queue_pending
  ON invoice_notification_queue(status, next_attempt_at, id);

