/** A single read-only customer scope for staff Branch/POP aggregate and row queries.
 * Customers without an unambiguous, active MikroTik mapping fail closed.
 * Bind the authenticated staffId once for each use in an SQL statement.
 * Admin/super-admin exemptions must be checked by the caller's authenticated role.
 */
export const STAFF_CUSTOMER_SCOPE_SQL = `EXISTS(
   SELECT 1 FROM customers scoped_c
   LEFT JOIN packages scoped_pkg ON scoped_pkg.id=scoped_c.package_id
   JOIN erp_mikrotik_routers scoped_router
     ON scoped_router.id=COALESCE(
       NULLIF(scoped_c.mikrotik_router_id,0),NULLIF(scoped_pkg.mikrotik_router_id,0),
       (SELECT d.router_id FROM customer_network_devices d
        WHERE d.customer_id=scoped_c.id AND d.router_id IS NOT NULL AND d.status!='retired' LIMIT 1))
     AND scoped_router.is_active=1
   JOIN staff_branch_scopes scoped_staff
     ON scoped_staff.staff_id=? AND scoped_staff.branch_id=scoped_router.branch_id
     AND (scoped_staff.pop_id=scoped_router.pop_id OR (scoped_staff.pop_id IS NULL
       AND (NOT EXISTS(SELECT 1 FROM staff_role_assignments assignment JOIN roles r ON r.id=assignment.role_id
            WHERE assignment.staff_id=scoped_staff.staff_id AND r.role_key='pop_admin')
            OR EXISTS(SELECT 1 FROM staff_role_assignments assignment JOIN roles r ON r.id=assignment.role_id
            WHERE assignment.staff_id=scoped_staff.staff_id AND r.role_key='branch_admin'))))
   WHERE scoped_c.id=c.id AND scoped_c.archived_at IS NULL
     AND NOT EXISTS(SELECT 1 FROM customer_network_devices conflicting_device
       WHERE conflicting_device.customer_id=scoped_c.id AND conflicting_device.router_id IS NOT NULL
         AND conflicting_device.status!='retired' AND conflicting_device.router_id<>scoped_router.id)
 )`;
