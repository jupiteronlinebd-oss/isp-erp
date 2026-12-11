-- Isolated test fixture only. The installed review context and the two payment
-- triggers relevant to the API. No customer data or production migration.
CREATE TABLE daily_collection_review_context (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  reviewer_id INTEGER NOT NULL CHECK(typeof(reviewer_id) = 'integer' AND reviewer_id > 0),
  payment_ids TEXT NOT NULL
);
CREATE TRIGGER trg_payment_no_self_approval
BEFORE UPDATE OF payment_status, approved_by ON payments
WHEN NEW.payment_status IN ('completed','rejected')
 AND NEW.approved_by IS NOT NULL
 AND NEW.approved_by = NEW.received_by
 AND NOT EXISTS (
   SELECT 1 FROM daily_collection_review_context ctx, json_each(ctx.payment_ids) selected
   WHERE ctx.singleton=1 AND ctx.reviewer_id=NEW.approved_by AND selected.value=OLD.id
     AND OLD.payment_status='pending' AND NEW.payment_status='completed'
     AND OLD.approved_by IS NULL AND OLD.approved_at IS NULL
     AND OLD.entry_by=NEW.approved_by AND OLD.received_by=NEW.approved_by
     AND NEW.entry_by=OLD.entry_by AND NEW.received_by=OLD.received_by AND NEW.id=OLD.id
 )
BEGIN
 SELECT RAISE(ABORT, 'Payment receiver cannot approve or reject their own payment');
END;
CREATE TRIGGER daily_collection_scoped_review
BEFORE UPDATE OF payment_status,approved_by ON payments
WHEN OLD.payment_status='pending' AND NEW.payment_status IN ('completed','rejected')
  AND NEW.approved_by IS NOT NULL
  AND EXISTS(SELECT 1 FROM staff a WHERE a.id=NEW.approved_by AND a.role NOT IN ('admin','super_admin'))
  AND EXISTS(SELECT 1 FROM staff_role_assignments ra JOIN roles r ON r.id=ra.role_id
             WHERE ra.staff_id=NEW.approved_by AND r.role_key IN ('branch_admin','pop_admin'))
  AND (OLD.entry_by IS NULL OR NOT EXISTS (
    SELECT 1 FROM customers c
    LEFT JOIN packages pkg ON pkg.id=c.package_id
    JOIN erp_mikrotik_routers router ON router.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0),
      (SELECT d.router_id FROM customer_network_devices d
       WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status<>'retired' LIMIT 1))
      AND router.is_active=1
    JOIN staff_branch_scopes sc ON sc.staff_id=NEW.approved_by AND sc.branch_id=router.branch_id
      AND (sc.pop_id=router.pop_id OR (sc.pop_id IS NULL AND (
        EXISTS(SELECT 1 FROM staff_role_assignments ra JOIN roles r ON r.id=ra.role_id
               WHERE ra.staff_id=NEW.approved_by AND r.role_key='branch_admin')
        OR NOT EXISTS(SELECT 1 FROM staff_role_assignments ra JOIN roles r ON r.id=ra.role_id
               WHERE ra.staff_id=NEW.approved_by AND r.role_key='pop_admin')
      )))
    WHERE c.id=OLD.customer_id AND c.archived_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM customer_network_devices d
        WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status<>'retired' AND d.router_id<>router.id)
  ))
BEGIN SELECT RAISE(ABORT,'Payment outside assigned Branch / POP or not a staff collection'); END;
