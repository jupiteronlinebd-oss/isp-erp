-- These are RBAC assignments, not the global staff admin status. Deployment
-- never assigns the new roles or changes any existing staff member's scope.
INSERT INTO roles(role_key,role_name,description,is_system)
VALUES
 ('branch_admin','Branch Admin','Manage Daily Bill Collection for assigned branches',1),
 ('pop_admin','POP Admin','Manage Daily Bill Collection for assigned POPs',1);

INSERT INTO permissions(permission_key,module,action,description)
VALUES
 ('payments.collection.delete','payments','collection.delete','Remove unapproved staff collection entries within assigned scope'),
 ('payments.collection.reverse','payments','collection.reverse','Reverse eligible posted staff collections within assigned scope');

INSERT INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r, permissions p
WHERE r.role_key IN ('branch_admin','pop_admin')
AND p.permission_key IN (
 'payments.view','payments.create','payments.approve','payments.entry.edit',
 'payments.remarks.edit','payments.collection.delete','payments.collection.reverse'
);

-- Check assigned branch and POP at write time as well as at request time.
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

-- Keep every existing staff/cashier customer query safe without changing its scope semantics.
CREATE TRIGGER pop_admin_role_requires_exact_scope
BEFORE INSERT ON staff_role_assignments
WHEN EXISTS(SELECT 1 FROM roles WHERE id=NEW.role_id AND role_key='pop_admin')
 AND (EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=NEW.staff_id AND pop_id IS NULL)
   OR NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=NEW.staff_id AND pop_id IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'POP Admin requires exact POP assignments only'); END;
CREATE TRIGGER pop_admin_role_update_requires_exact_scope
BEFORE UPDATE OF staff_id,role_id ON staff_role_assignments
WHEN EXISTS(SELECT 1 FROM roles WHERE id=NEW.role_id AND role_key='pop_admin')
 AND (EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=NEW.staff_id AND pop_id IS NULL)
   OR NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=NEW.staff_id AND pop_id IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'POP Admin requires exact POP assignments only'); END;
CREATE TRIGGER pop_admin_scope_no_branch_wildcard
BEFORE INSERT ON staff_branch_scopes
WHEN NEW.pop_id IS NULL AND EXISTS(SELECT 1 FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id WHERE a.staff_id=NEW.staff_id AND r.role_key='pop_admin')
BEGIN SELECT RAISE(ABORT,'POP Admin cannot receive a whole-branch scope'); END;
CREATE TRIGGER pop_admin_scope_update_no_branch_wildcard
BEFORE UPDATE OF staff_id,pop_id ON staff_branch_scopes
WHEN NEW.pop_id IS NULL AND EXISTS(SELECT 1 FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id WHERE a.staff_id=NEW.staff_id AND r.role_key='pop_admin')
BEGIN SELECT RAISE(ABORT,'POP Admin cannot receive a whole-branch scope'); END;
