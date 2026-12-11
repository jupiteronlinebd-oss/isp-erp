-- Additive auto-billing schema. Does not create invoices or modify existing business records.
-- Keep the legacy customers table unchanged. D1 cannot add another column
-- to that table. WITHOUT ROWID preserves last_insert_rowid for existing
-- same-batch customer extensions.
CREATE TABLE IF NOT EXISTS activation_invoice_request (
  request_id TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS activation_invoice_coverage (
  invoice_id INTEGER PRIMARY KEY REFERENCES invoices(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL CHECK (start_date <= end_date),
  recurring_day INTEGER NOT NULL CHECK (recurring_day BETWEEN 1 AND 31),
  UNIQUE(customer_id,start_date)
);
CREATE INDEX IF NOT EXISTS activation_invoice_latest ON activation_invoice_coverage(customer_id,end_date DESC);

CREATE TRIGGER IF NOT EXISTS activation_invoice_coverage_no_overlap
BEFORE INSERT ON activation_invoice_coverage
WHEN EXISTS (
  SELECT 1 FROM activation_invoice_coverage added
  WHERE added.customer_id=NEW.customer_id
    AND added.start_date<=NEW.end_date AND added.end_date>=NEW.start_date
) OR NOT EXISTS (
  SELECT 1 FROM invoices i WHERE i.id=NEW.invoice_id AND i.customer_id=NEW.customer_id
)
BEGIN
  SELECT RAISE(ABORT,'invalid or overlapping invoice coverage');
END;

-- Retain a durable review stop if an enrolled client becomes non-billable.
-- Restoring Active alone is not proof of service in the missed interval.
CREATE TABLE IF NOT EXISTS activation_invoice_review_stop (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE RESTRICT,
  stopped_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TRIGGER IF NOT EXISTS activation_invoice_stop_when_ineligible
AFTER UPDATE OF status,billing_status,monthly_bill,archived_at ON customers
WHEN (NEW.archived_at IS NOT NULL OR coalesce(lower(trim(NEW.status)),'')<>'active'
  OR coalesce(lower(trim(NEW.billing_status)),'')<>'active' OR coalesce(round(NEW.monthly_bill,2),0)<=0)
  AND EXISTS (SELECT 1 FROM activation_invoice_coverage WHERE customer_id=NEW.id)
BEGIN
  INSERT OR IGNORE INTO activation_invoice_review_stop(customer_id) VALUES(NEW.id);
END;
CREATE TABLE IF NOT EXISTS activation_invoice_assertion (
  ok INTEGER PRIMARY KEY CHECK(ok=1)
);
