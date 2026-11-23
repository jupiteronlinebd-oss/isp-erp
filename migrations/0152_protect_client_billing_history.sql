-- Staff workflows archive records through the existing independently reviewed request.
CREATE TRIGGER IF NOT EXISTS erp_retain_customer_history BEFORE DELETE ON customers
WHEN EXISTS(SELECT 1 FROM payments WHERE customer_id=OLD.id)
  OR EXISTS(SELECT 1 FROM invoices WHERE customer_id=OLD.id)
  OR EXISTS(SELECT 1 FROM customer_network_devices WHERE customer_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'Customer has billing, payment or device history'); END;

CREATE TRIGGER IF NOT EXISTS erp_retain_settled_invoice BEFORE DELETE ON invoices
WHEN EXISTS(SELECT 1 FROM payments WHERE invoice_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'Invoice has payment history'); END;

CREATE TRIGGER IF NOT EXISTS erp_retain_payment_entry BEFORE DELETE ON payments
BEGIN SELECT RAISE(ABORT,'Retain the payment entry and use the authorized correction workflow'); END;

CREATE TRIGGER IF NOT EXISTS erp_retain_package_references BEFORE DELETE ON packages
WHEN EXISTS(SELECT 1 FROM customers WHERE package_id=OLD.id)
  OR EXISTS(SELECT 1 FROM invoices WHERE package_id=OLD.id)
  OR EXISTS(SELECT 1 FROM customer_requests WHERE requested_package_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'Package is referenced by customer or billing data'); END;

CREATE TRIGGER IF NOT EXISTS erp_retain_customer_option BEFORE DELETE ON config_options
WHEN EXISTS(SELECT 1 FROM config_options WHERE parent_id=OLD.id)
  OR EXISTS(SELECT 1 FROM packages WHERE client_type_id=OLD.id)
  OR EXISTS(SELECT 1 FROM customer_requests WHERE zone_id=OLD.id OR subzone_id=OLD.id)
  OR EXISTS(SELECT 1 FROM customers c WHERE
     (OLD.category='box' AND c.box_id=OLD.id)
     OR lower(trim(CASE OLD.category WHEN 'client-type' THEN c.client_type WHEN 'connection-type' THEN c.connection_type
        WHEN 'protocol-type' THEN c.protocol_type WHEN 'billing-status' THEN c.billing_status END)) IN (lower(trim(OLD.name)),NULLIF(lower(trim(OLD.code)),'')))
  OR (OLD.category='zone' AND EXISTS(SELECT 1 FROM customer_locations WHERE zone=OLD.name))
BEGIN SELECT RAISE(ABORT,'Option is linked to existing records'); END;
