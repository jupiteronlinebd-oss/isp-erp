-- Preserve the earlier trigger and existing invoice coverage; extend the stop to type changes.
CREATE TRIGGER IF NOT EXISTS activation_invoice_stop_when_type_changes
AFTER UPDATE OF client_type ON customers
WHEN lower(trim(coalesce(NEW.client_type,''))) IN ('free','personal')
  AND EXISTS(SELECT 1 FROM activation_invoice_coverage WHERE customer_id=NEW.id)
BEGIN
  INSERT OR IGNORE INTO activation_invoice_review_stop(customer_id) VALUES(NEW.id);
END;
