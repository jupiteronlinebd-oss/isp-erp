/** Shared read-only identity guard for one customer's ONU observations.
 * Required aliases: c customer, p package, r ERP router, m mapping, o ONU,
 * d OLT device. Bind allBranches (0/1), then staffId. Never infer identity
 * merely from a matching ONU label, serial, subscriber name or learned MAC.
 */
export const VERIFIED_CUSTOMER_ONU_SQL = `
  m.customer_id=c.id AND c.archived_at IS NULL
  AND m.confidence IN ('manual','auto_mac')
  AND (SELECT COUNT(*) FROM nms_onu_pppoe_mappings eligible
    WHERE eligible.customer_id=c.id AND eligible.confidence IN ('manual','auto_mac'))=1
  AND r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
  AND lower(trim(m.pppoe_username))=lower(trim(c.username)) AND trim(COALESCE(c.username,''))<>''
  AND d.branch_id IS r.branch_id AND d.pop_id IS r.pop_id AND lower(COALESCE(d.status,''))!='archived'
  AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc
    WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id)))
  AND NOT EXISTS(SELECT 1 FROM customer_network_devices conflict
    WHERE conflict.customer_id=c.id AND conflict.status!='retired' AND conflict.router_id IS NOT NULL AND conflict.router_id<>r.id)
  AND NOT EXISTS(SELECT 1 FROM customers other LEFT JOIN packages op ON op.id=other.package_id
    WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(trim(other.username))=lower(trim(c.username))
      AND COALESCE(other.mikrotik_router_id,op.mikrotik_router_id)=r.id)
  AND (m.confidence='manual' OR (
    (EXISTS(SELECT 1 FROM network_device_router_links link
       WHERE link.device_id=d.id AND link.router_id=r.id AND link.removed_at IS NULL)
     OR EXISTS(SELECT 1 FROM network_ingest_device_map device_map
       JOIN network_ingest_routers ingest ON ingest.id=device_map.router_id AND ingest.is_active=1
       WHERE device_map.device_id=d.id AND ingest.mikrotik_router_id=r.id))
    AND NOT EXISTS(SELECT 1 FROM nms_olt_onus other_onu WHERE other_onu.id<>o.id
      AND replace(replace(replace(upper(trim(other_onu.learned_mac)),':',''),'-',''),' ','')=
          replace(replace(replace(upper(trim(o.learned_mac)),':',''),'-',''),' ',''))))
  AND (m.confidence='manual' OR (
    length(replace(replace(replace(upper(trim(o.learned_mac)),':',''),'-',''),' ',''))=12
    AND replace(replace(replace(upper(trim(o.learned_mac)),':',''),'-',''),' ','') NOT GLOB '*[^0-9A-F]*'
    AND replace(replace(replace(upper(trim(o.learned_mac)),':',''),'-',''),' ','')=
        replace(replace(replace(upper(trim(m.caller_id_mac)),':',''),'-',''),' ','')))
`;
