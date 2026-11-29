import { VERIFIED_CUSTOMER_ONU_SQL } from "./verified-customer-onu.server";
import { assistantConfig,handleServiceRequest,supportTenant,type SupportEnv } from "./support-assistant.server";

export const verifiedOpticalSource=`FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
 JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id JOIN nms_olt_onus o ON o.id=m.onu_id
 JOIN network_devices d ON d.id=o.olt_device_id WHERE ${VERIFIED_CUSTOMER_ONU_SQL}`;
export async function nearestSplitter(db:D1Database,customer:number,lat:number,lon:number) {
  const scale=Math.cos(lat*Math.PI/180)**2;
  return db.prepare(`SELECT s.name,s.id FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers r ON r.id=coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id) AND r.is_active=1
    JOIN nms_splitters s ON s.branch_id=r.branch_id AND s.pop_id IS r.pop_id
    WHERE c.id=? AND c.archived_at IS NULL AND s.latitude BETWEEN -90 AND 90 AND s.longitude BETWEEN -180 AND 180
    AND NOT EXISTS(SELECT 1 FROM customer_network_devices cd WHERE cd.customer_id=c.id AND cd.status!='retired' AND cd.router_id<>r.id)
    AND cast(substr(s.split_ratio,3) AS INTEGER) > (SELECT count(*) FROM nms_onu_paths path WHERE path.leaf_splitter_id=s.id)
      + (SELECT count(*) FROM nms_splitters child WHERE child.parent_splitter_id=s.id)
    ORDER BY (s.latitude-?)*(s.latitude-?) + ?*(s.longitude-?)*(s.longitude-?),s.id LIMIT 1`)
    .bind(customer,lat,lat,scale,lon,lon).first<{name:string;id:number}>();
}
// Called after a verified OLT ingest. Limit work to this OLT and the accepted telemetry window.
export async function processOpticalSupport(env:SupportEnv,olt:number) {
  const tenant=await supportTenant(env),db=env.DB,config=await assistantConfig(db,tenant);
  if(!config.app_enabled&&!config.portal_enabled)return;
  const low=await db.prepare("SELECT c.id,o.rx_power_dbm,o.id AS onu_id "+verifiedOpticalSource+
    " AND d.id=? AND o.status='online' AND o.rx_power_dbm < -25 AND datetime(o.last_seen_at) BETWEEN datetime('now','-5 minutes') AND datetime('now')"+
    " AND NOT EXISTS(SELECT 1 FROM tickets t WHERE t.customer_id=c.id AND t.subject='Preventive Optical Maintenance' AND t.status IN ('open','pending','in_progress')) ORDER BY o.rx_power_dbm,c.id LIMIT 10")
    .bind(1,0,olt).all<{id:number;rx_power_dbm:number;onu_id:number}>();
  for(const c of low.results)await handleServiceRequest(env,c.id,crypto.randomUUID(),"optical",config,"en","Verified ONU Rx "+c.rx_power_dbm+" dBm.");
  const affected=await db.prepare("SELECT o.pon_port_key AS pon,COUNT(DISTINCT c.id) AS clients,MIN(tr.offline_at) AS first_seen,MAX(tr.offline_at) AS last_seen "+
    verifiedOpticalSource.replace(" WHERE "," JOIN support_onu_transitions tr ON tr.onu_id=o.id WHERE ")+
    " AND d.id=? AND o.status IN ('offline','los') AND tr.offline_at BETWEEN datetime('now','-3 minutes') AND datetime('now') GROUP BY o.pon_port_key HAVING COUNT(DISTINCT c.id)>=5")
    .bind(1,0,olt).all<{pon:string;clients:number;first_seen:string;last_seen:string}>();
  for(const row of affected.results){
  await db.prepare(`INSERT INTO support_pon_incidents(tenant_id,olt_id,pon_key,clients,first_seen,last_seen) VALUES(?,?,?,?,?,?)
    ON CONFLICT(tenant_id,olt_id,pon_key) DO UPDATE SET clients=excluded.clients,
    first_seen=CASE WHEN datetime(last_seen,'+3 minutes')<excluded.first_seen THEN excluded.first_seen ELSE first_seen END,last_seen=excluded.last_seen
    WHERE excluded.last_seen>last_seen OR excluded.clients<>clients`).bind(tenant,olt,row.pon,row.clients,row.first_seen,row.last_seen).run();
  await db.prepare("INSERT INTO nms_alert_events(device_id,entity_kind,entity_key,severity,message) SELECT ?,'support_pon',?,'critical',? WHERE NOT EXISTS(SELECT 1 FROM nms_alert_events WHERE device_id=? AND entity_kind='support_pon' AND entity_key=? AND resolved_at IS NULL)")
    .bind(olt,row.pon,"PON "+row.pon+" · "+row.clients+" clients offline within three minutes. Maintenance required.",olt,row.pon).run();
  const alert=await db.prepare("SELECT id,message FROM nms_alert_events WHERE device_id=? AND entity_kind='support_pon' AND entity_key=? AND resolved_at IS NULL ORDER BY id DESC LIMIT 1").bind(olt,row.pon).first<{id:number;message:string}>();
  if(alert)await db.prepare("INSERT OR IGNORE INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,original_message) SELECT ?,c.id,?,'system',? "+verifiedOpticalSource+" AND d.id=? AND o.pon_port_key=? AND o.status IN ('offline','los')").bind(tenant,"pon-"+alert.id,alert.message,1,0,olt,row.pon).run();
  }
  // Resolve only when fresh online evidence exists and no mapped ONU on the PON remains down.
  await db.prepare(`UPDATE nms_alert_events SET resolved_at=datetime('now') WHERE device_id=? AND entity_kind='support_pon' AND resolved_at IS NULL
    AND EXISTS(SELECT 1 FROM nms_olt_onus o WHERE o.olt_device_id=? AND o.pon_port_key=nms_alert_events.entity_key AND o.status='online' AND datetime(o.last_seen_at)>=datetime('now','-3 minutes'))
    AND NOT EXISTS(SELECT 1 FROM nms_olt_onus o WHERE o.olt_device_id=? AND o.pon_port_key=nms_alert_events.entity_key AND o.status IN ('offline','los','unknown'))`).bind(olt,olt,olt).run();
}
