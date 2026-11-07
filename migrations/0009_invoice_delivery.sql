ALTER TABLE invoices ADD COLUMN access_token_hash TEXT;
ALTER TABLE invoices ADD COLUMN access_expires_at TEXT;
CREATE INDEX IF NOT EXISTS idx_invoices_access_token_hash ON invoices(access_token_hash);
CREATE TABLE IF NOT EXISTS invoice_notifications (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 invoice_id INTEGER NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('sms','email')),
 recipient TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('queued','sent','failed','not_configured')),
 detail TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invoice_notifications_invoice ON invoice_notifications(invoice_id,created_at DESC);
