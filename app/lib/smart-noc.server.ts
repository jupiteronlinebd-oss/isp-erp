import { collectionDeviceSql } from "./collector-policy.server";
import { effectiveInventoryCollectionSql, parseCollection } from "./mikrotik-collection.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "./verified-customer-onu.server";
import { assistantConfig,handleServiceRequest,supportTenant,supportError,type SupportEnv } from "./support-assistant.server";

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


type Optical = {id:number; device:number; pon:string; splitter:number|null; status:string; rx:number|null; stamp:number; down:number|null};
type Loss = {id:number; device:number; target:string; loss:number; stamp:number; policy:string|null};
const fresh = (field:string) => `unixepoch(${field}) BETWEEN unixepoch('now')-180 AND unixepoch('now')`;
// Preserve the installation and router ownership guards from readRouterLiveReadings.
// A matching POP alone does not authorize a router managed by a different installation.
const installed = "EXISTS(SELECT 1 FROM reseller_wallet_installation i WHERE i.singleton=1 AND i.tenant_id=?)";
const ownedRouter = `EXISTS(SELECT 1 FROM reseller_wallet_installation i WHERE i.singleton=1 AND i.tenant_id=?
  AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers foreign_owner
    WHERE foreign_owner.router_id=r.id AND foreign_owner.tenant_id<>i.tenant_id))`;

// Reuse the same verified subscriber identity as preventive optical support.
// Neither the subscriber identity nor any raw router/agent credentials leave the ERP.
const opticalSql = `SELECT DISTINCT o.id,d.id AS device,o.pon_port_key AS pon,o.status,
    o.rx_power_dbm AS rx,unixepoch(o.last_seen_at) AS stamp,
    (SELECT unixepoch(tr.offline_at) FROM support_onu_transitions tr WHERE tr.onu_id=o.id) AS down,
    (SELECT s.id FROM nms_onu_paths path JOIN nms_splitters s ON s.id=path.leaf_splitter_id
      WHERE path.onu_id=o.id AND s.branch_id IS d.branch_id AND s.pop_id=d.pop_id) AS splitter
    ${verifiedOpticalSource}
    AND d.pop_id=? AND EXISTS(SELECT 1 FROM pops p WHERE p.id=d.pop_id AND p.branch_id IS d.branch_id AND p.status='active')
    AND ${ownedRouter} AND ${collectionDeviceSql("device","d.id")} AND ${fresh("o.last_seen_at")}
    AND length(trim(o.pon_port_key)) BETWEEN 1 AND 80
    AND (SELECT count(*) FROM nms_onu_pppoe_mappings mm WHERE mm.onu_id=o.id AND mm.confidence IN ('manual','auto_mac'))=1`;

// Bounded latest-sample index seeks, including the active custom target revision.
// Ingest and inventory IDs are different namespaces. Never infer one from the other.
const lossSql = `WITH scoped AS (
  SELECT t.id, r.id AS device, ${effectiveInventoryCollectionSql} AS policy
  FROM network_ingest_routers t JOIN erp_mikrotik_routers r ON r.id=t.mikrotik_router_id
  JOIN pops pop ON pop.id=r.pop_id AND pop.branch_id IS r.branch_id AND pop.status='active'
  WHERE r.pop_id=? AND ${ownedRouter} AND r.is_active=1 AND t.is_active=1 AND t.id>=?
), latest AS (
  SELECT r.id,r.device,r.policy,p.target_key AS target,p.packet_loss AS loss,unixepoch(p.source_timestamp) AS stamp
  FROM scoped r CROSS JOIN json_each('["google","facebook","youtube","whatsapp","imo","cloudflare","gateway"]') k
  JOIN network_router_ping_samples p ON p.id=(SELECT s.id FROM network_router_ping_samples s
    WHERE s.router_id=r.id AND s.target_key=k.value ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)
  WHERE ${fresh("p.received_at")}
  UNION ALL
  SELECT r.id,r.device,r.policy,p.target_key,p.packet_loss,unixepoch(p.source_timestamp)
  FROM scoped r CROSS JOIN network_ping_targets k
  JOIN network_custom_ping_samples p ON p.id=(SELECT s.id FROM network_custom_ping_samples s
    WHERE s.router_id=r.id AND s.target_key=k.target_key ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)
  WHERE ${fresh("p.received_at")} AND k.is_enabled=1 AND p.target_address=k.address AND julianday(p.source_timestamp)>=julianday(k.updated_at)
) SELECT * FROM latest WHERE stamp BETWEEN unixepoch('now')-180 AND unixepoch('now') AND loss BETWEEN 0 AND 100`;

const positive = (v:unknown):v is number => Number.isSafeInteger(v) && Number(v)>0;
const safeTarget = (v:unknown):v is string => typeof v==="string" && /^[a-z0-9_]{1,48}$/.test(v);
const relayFilter = `FROM nms_alert_rules a JOIN pops p ON p.id=? AND p.status='active'
  WHERE ${installed} AND a.is_enabled=1 AND (a.pop_id IS NULL OR a.pop_id=p.id) AND (a.branch_id IS NULL OR a.branch_id=p.branch_id)
  AND a.webhook_kind IN ('telegram','whatsapp') AND length(trim(a.webhook_url))>0
  AND a.rule_type IN ('group_power_drop','onu_power','device_down')`;

/** Called only after the enrolled node, installation, POP and active collection policy are checked. */
export async function smartNocRequest(db:D1Database,tenant:string,pop:number,b:Record<string,unknown>) {
  const invalid=()=>supportError(400,"Invalid Smart NOC selection");
  if(!positive(pop))return invalid();
  if(b.op==="noc-snapshot"){
    const cursor=b.after??0;
    if(cursor!==0&&!positive(cursor))return invalid();
    const scope={tenant,pop};
    if(b.feed==="rules"){
      const rules=await db.prepare(`SELECT a.id,a.rule_type AS kind ${relayFilter} ORDER BY a.id LIMIT 65`)
        .bind(pop,tenant).all<{id:number;kind:string}>();
      if(rules.results.length>64)return supportError(409,"Review Smart NOC relay scope");
      return {...scope,rows:rules.results};
    }
    if(b.feed==="optical"){
      const result=await db.prepare(opticalSql+" AND o.id>? ORDER BY o.id LIMIT 33")
        .bind(1,0,pop,tenant,cursor).all<Optical>();
      return {...scope,rows:result.results.slice(0,32),more:result.results.length>32};
    }
    if(b.feed!=="ping" || (cursor!==0&&!safeTarget(b.target)))return invalid();
    const result=await db.prepare(lossSql+" AND (id>? OR target>?) ORDER BY id,target LIMIT 49")
      .bind(pop,tenant,cursor,cursor,cursor===0?"":b.target).all<Loss>();
    const next=result.results[47];
    return {...scope,rows:result.results.slice(0,48).filter(row=>parseCollection(row.policy).ping)
      .map(({policy:_,...row})=>row),next:result.results.length>48?[next.id,next.target]:null};
  }
  if(b.op!=="noc-relay"||!positive(b.rule)||!positive(b.id)||!positive(b.device)||!positive(b.stamp))return invalid();
  const kind=b.kind==="pon"?"group_power_drop":b.kind==="rx"?"onu_power":b.kind==="ping"?"device_down":null;
  if(!kind)return invalid();

  // A node may report a signal only. It cannot supply a destination or message.
  // Recheck the current scope, rule and recent observation after the local claim.
  const rule=await db.prepare(`SELECT a.webhook_url,a.webhook_kind ${relayFilter} AND a.id=? AND a.rule_type=?`)
    .bind(pop,tenant,b.rule,kind).first<{webhook_url:string;webhook_kind:"telegram"|"whatsapp"}>();
  const stale={state:"skipped"} as const;
  if(!rule)return stale;
  let message:string,identity:string;
  if(b.kind==="ping"){
    if(!safeTarget(b.target))return invalid();
    const signal=await db.prepare(lossSql+" AND id=? AND target=?").bind(pop,tenant,b.id,b.id,b.target).first<Loss>();
    if(!signal||signal.device!==b.device||signal.stamp!==b.stamp||!parseCollection(signal.policy).ping||signal.loss<5)return stale;
    message=`Router #${signal.device} · ${signal.target}: ping loss risk (${signal.loss}%). Check the uplink.`;
    identity=signal.id+"."+signal.target;
  }else{
    const signal=await db.prepare(opticalSql+" AND o.id=?").bind(1,0,pop,tenant,b.id).first<Optical>();
    if(!signal||signal.device!==b.device||signal.stamp!==b.stamp||!/^[a-zA-Z0-9_.:/@+-]{1,80}$/.test(signal.pon))return stale;
    const port=`OLT #${signal.device} · PON ${signal.pon}`;
    if(b.kind==="rx"){
      if(signal.status!=="online"||typeof signal.rx!=="number"||signal.rx< -80||signal.rx> -21)return stale;
      message=`${port} · ONU #${signal.id}: low optical power risk (${signal.rx} dBm). Inspect the drop fiber.`;
      identity=String(signal.id);
    }else{
      const affected=await db.prepare(`WITH obs AS (${opticalSql} AND d.id=? AND o.pon_port_key=?)
        SELECT count(*) AS n,CASE WHEN count(splitter)=count(*) AND min(splitter)=max(splitter)
          THEN min(splitter) END AS splitter FROM obs
        WHERE status IN ('offline','los') AND down BETWEEN unixepoch('now')-180 AND stamp`)
        .bind(1,0,pop,tenant,signal.device,signal.pon).first<{n:number;splitter:number|null}>();
      if(!affected||affected.n<2||!["offline","los"].includes(signal.status))return stale;
      message=`${port}: ${affected.n} subscribers dropped within 3 minutes. Possible fiber cut or splitter fault${affected.splitter?" (#"+affected.splitter+")":""}.`;
      identity=signal.device+"."+signal.pon;
    }
  }
  const {digestHex}=await import("./auth.server");
  const {sendNmsRelay}=await import("./collector-telemetry.server");
  const key=await digestHex(JSON.stringify([tenant,pop,b.rule,kind,identity,b.stamp]));
  const state=await sendNmsRelay(rule.webhook_url,{id:b.rule,severity:b.kind==="pon"?"critical":"warning",message},
    "noc-"+key,{channel:rule.webhook_kind});
  return {state};
}
