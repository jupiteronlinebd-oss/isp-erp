// Bridge ports describe the MikroTik side. The optical PON port comes only from OLT inventory.
export async function recordBridgeObservations(db:D1Database,routerId:number,rows:unknown[]) {
  const updates:D1PreparedStatement[]=[];
  const seen=new Set<string>();
  for(const item of rows){
    if(!item||typeof item!=="object")continue;
    const r=item as Record<string,unknown>;
    const name=typeof r.pppoe_username==="string"?r.pppoe_username.trim():"";
    const mac=typeof r.caller_id_mac==="string"?r.caller_id_mac.replace(/[:-]/g,"").toUpperCase():"";
    const port=typeof r.bridge_interface==="string"?r.bridge_interface.trim():"";
    const vlan=String(r.vlan_id??"").trim();
    if(!name||name.length>128||port.length>64||!/^[0-9A-F]{12}$/.test(mac)||
       mac==="000000000000" || (parseInt(mac.slice(0,2),16)&1)!==0 ||
       (vlan!==""&&(!/^\d{1,4}$/.test(vlan)||Number(vlan)>4094)))continue;
    const key=JSON.stringify([name,mac]);
    if(seen.has(key))continue;
    seen.add(key);
    updates.push(db.prepare(`INSERT INTO mikrotik_pppoe_bridge_observations(router_id,pppoe_username,caller_id_mac,bridge_interface,vlan_id)
      VALUES(?,?,?,?,?) ON CONFLICT(router_id,pppoe_username,caller_id_mac) DO UPDATE SET bridge_interface=excluded.bridge_interface,
      vlan_id=excluded.vlan_id,last_seen_at=datetime('now') WHERE bridge_interface IS NOT excluded.bridge_interface
      OR vlan_id IS NOT excluded.vlan_id OR last_seen_at<datetime('now','-60 seconds')`)
      .bind(routerId,name,mac,port||null,Number(vlan)||null));
  }
  if(!updates.length)return 0;
  // Reject collisions on both sides. Only a registered OLT linked to this router may contribute an ONU.
  // The existing automatic and manual mapping table remains the authority for the customer UI.
  updates.push(db.prepare(`WITH optical AS (
      SELECT o.id,upper(replace(replace(replace(trim(o.learned_mac),':',''),'-',''),'.','')) AS mac
      FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id
      JOIN network_device_router_links l ON l.device_id=d.id AND l.removed_at IS NULL
      JOIN erp_mikrotik_routers r ON r.id=l.router_id AND r.is_active=1
      WHERE r.id=? AND lower(coalesce(d.status,''))!='archived' AND d.branch_id IS r.branch_id AND d.pop_id IS r.pop_id
    ), subscribers AS (
      SELECT b.*,c.id AS customer_id FROM mikrotik_pppoe_bridge_observations b
      JOIN customers c ON c.archived_at IS NULL AND c.username=b.pppoe_username AND lower(c.protocol_type)='pppoe'
      LEFT JOIN packages p ON p.id=c.package_id
      WHERE b.router_id=? AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=b.router_id
        AND b.last_seen_at>=datetime('now','-10 minutes')
        AND NOT EXISTS(SELECT 1 FROM mikrotik_pppoe_bridge_observations other WHERE other.router_id=b.router_id
          AND other.caller_id_mac=b.caller_id_mac AND other.pppoe_username<>b.pppoe_username AND other.last_seen_at>=datetime('now','-10 minutes'))
    )
    INSERT INTO nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,caller_id_mac,confidence,last_confirmed_at,router_bridge_interface,router_vlan_id)
    SELECT o.id,s.customer_id,s.pppoe_username,s.caller_id_mac,'auto_mac',s.last_seen_at,s.bridge_interface,s.vlan_id
    FROM optical o JOIN subscribers s ON s.caller_id_mac=o.mac
    WHERE o.mac IN (SELECT mac FROM optical GROUP BY mac HAVING COUNT(*)=1)
      AND s.caller_id_mac IN (SELECT caller_id_mac FROM subscribers GROUP BY caller_id_mac HAVING COUNT(*)=1)
    ON CONFLICT(onu_id) DO UPDATE SET customer_id=excluded.customer_id,pppoe_username=excluded.pppoe_username,
      caller_id_mac=excluded.caller_id_mac,last_confirmed_at=excluded.last_confirmed_at,router_bridge_interface=excluded.router_bridge_interface,
      router_vlan_id=excluded.router_vlan_id WHERE nms_onu_pppoe_mappings.confidence='auto_mac'
      AND (last_confirmed_at IS NOT excluded.last_confirmed_at OR customer_id IS NOT excluded.customer_id
      OR router_bridge_interface IS NOT excluded.router_bridge_interface OR router_vlan_id IS NOT excluded.router_vlan_id)`).bind(routerId,routerId));
  updates.push(db.prepare("DELETE FROM mikrotik_pppoe_bridge_observations WHERE router_id=? AND last_seen_at<datetime('now','-1 day')").bind(routerId));
  await db.batch(updates);
  return seen.size;
}
