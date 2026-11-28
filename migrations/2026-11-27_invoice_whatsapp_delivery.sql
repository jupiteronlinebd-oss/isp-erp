-- Keep invoice consent separate from support and outage messaging preferences.
ALTER TABLE customer_notification_consent ADD COLUMN invoice_whatsapp_phone TEXT;
ALTER TABLE customer_notification_consent ADD COLUMN invoice_whatsapp_consent_at TEXT;
-- The existing SMS/Email queue has a two-channel CHECK constraint. Preserve it
-- instead of rebuilding live tables. This channel uses existing invoice events
-- and customer consent. Unconfigured or pre-activation rows cannot send.
CREATE TABLE IF NOT EXISTS invoice_whatsapp_delivery (
  invoice_id INTEGER PRIMARY KEY REFERENCES invoices(id),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','skipped','not_configured','unknown','delivered','read')),
  reason TEXT,
  provider_error_code INTEGER,
  provider_message_id TEXT UNIQUE,
  provider_status_at INTEGER,
  dispatched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS invoice_whatsapp_delivery_pending
  ON invoice_whatsapp_delivery(status,created_at,invoice_id);
CREATE TRIGGER IF NOT EXISTS invoice_whatsapp_scheduled_enqueue
AFTER INSERT ON invoice_generation_runs
WHEN NEW.source='scheduled' 
BEGIN
  INSERT OR IGNORE INTO invoice_whatsapp_delivery(invoice_id)
  SELECT id FROM invoices WHERE billing_run_id=NEW.run_id AND archived_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS invoice_whatsapp_tracked_enqueue
AFTER INSERT ON activation_invoice_coverage
BEGIN
  INSERT OR IGNORE INTO invoice_whatsapp_delivery(invoice_id)
  SELECT id FROM invoices WHERE id=NEW.invoice_id AND customer_id=NEW.customer_id AND archived_at IS NULL;
END;
