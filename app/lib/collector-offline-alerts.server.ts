import {hasPermission,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import type {CatalogEnv} from "./collector-profiles.server";
import {automationActor,automationSchema} from "./collector-automation-auth.server";

type Policy={tenant_id:string;enabled:number;threshold_seconds:number;rule_ids:string;updated_by:number;authorized_ms:number;revision:number};
const fail=(status:number,message:string):never=>{throw Response.json({success:false,error:message},{status,headers:{"Cache-Control":"private, no-store"}})};
const keys=(value:string):number[]=>{try{const ids:unknown=JSON.parse(value);return Array.isArray(ids)&&ids.length<=3&&ids.every(id=>Number.isSafeInteger(id)&&id>0)&&new Set(ids).size===ids.length?ids:[];}catch{return [];}};
const policy=(db:D1Database,tenant:string)=>db.prepare("SELECT * FROM collector_host_alert_settings WHERE tenant_id=?").bind(tenant).first<Policy>();
async function permitted(env:CatalogEnv,actor:StaffSession){
 return actor.role==="super_admin"&&hasPermission(actor,"network.nms.alerts.manage")&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
}
export async function collectorAlertBoard(env:CatalogEnv,actor:StaffSession){
 if(!await permitted(env,actor))fail(403,"Installation alert administrator required.");
 if(!await automationSchema(env.DB))return {available:false as const,message:"Collector automation migration is unavailable."};
 const tenant=await installationTenant(env),saved=await policy(env.DB,tenant);
 const rules=(await env.DB.prepare(`SELECT r.id,r.webhook_kind AS channel,r.pop_id,r.branch_id,p.name AS pop_name,b.name AS branch_name,
  r.webhook_url IS NOT NULL AS configured FROM nms_alert_rules r LEFT JOIN pops p ON p.id=r.pop_id LEFT JOIN branches b ON b.id=r.branch_id
  WHERE r.is_enabled=1 AND r.rule_type='device_down' AND r.webhook_kind IN ('telegram','whatsapp','generic') AND r.webhook_url IS NOT NULL ORDER BY r.id LIMIT 100`).all<{id:number;channel:string|null;pop_id:number|null;branch_id:number|null;pop_name:string|null;branch_name:string|null;configured:number}>()).results;
 const events=(await env.DB.prepare(`SELECT e.id,e.message,e.detected_at,e.resolved_at,e.delivery_status,d.status AS delivery_attempt
  FROM nms_alert_events e LEFT JOIN collector_host_alert_deliveries d ON d.alert_id=e.id WHERE e.entity_kind='collector_host'
  AND json_extract(e.entity_key,'$[0]')=? ORDER BY e.id DESC LIMIT 30`).bind(tenant).all()).results;
 return {available:true as const,enabled:saved?.enabled===1,threshold_seconds:saved?.threshold_seconds??180,rule_ids:keys(saved?.rule_ids??"[]"),revision:saved?.revision??0,
  rules,events,checked_every_minutes:5,canManage:true};
}
export async function saveCollectorAlertSettings(env:CatalogEnv,actor:StaffSession,input:Record<string,unknown>,now=Date.now()){
 if(!await permitted(env,actor))fail(403,"Installation alert administrator required.");
 const ids=Array.isArray(input.rule_ids)?input.rule_ids:[];
 if(input.tenant_id!==undefined||typeof input.enabled!=="boolean"||!Array.isArray(input.rule_ids)||ids.length>3||new Set(ids).size!==ids.length||ids.some(id=>!Number.isSafeInteger(id)||Number(id)<1)||
  input.enabled&&!ids.length||!Number.isSafeInteger(input.threshold_seconds)||Number(input.threshold_seconds)<60||Number(input.threshold_seconds)>86400||!Number.isSafeInteger(input.revision)||Number(input.revision)<0)fail(400,"Invalid collector offline alert settings.");
 if(!await automationSchema(env.DB))fail(409,"Collector automation migration is unavailable.");
 const tenant=await installationTenant(env),db=env.DB;
 const configured=await db.prepare(`SELECT count(*) n FROM nms_alert_rules WHERE id IN (SELECT value FROM json_each(?)) AND is_enabled=1 AND rule_type='device_down'
 AND webhook_kind IN ('telegram','whatsapp','generic') AND webhook_url IS NOT NULL`).bind(JSON.stringify(ids)).first<{n:number}>();
 if(input.enabled&&configured?.n!==ids.length)fail(409,"Choose active, configured network alert destinations.");
 const write=Number(input.revision)===0?db.prepare("INSERT OR IGNORE INTO collector_host_alert_settings(tenant_id,enabled,threshold_seconds,rule_ids,updated_by,authorized_ms) VALUES(?,?,?,?,?,?)")
  .bind(tenant,input.enabled?1:0,input.threshold_seconds,JSON.stringify(ids),actor.staffId,now):db.prepare("UPDATE collector_host_alert_settings SET enabled=?,threshold_seconds=?,rule_ids=?,updated_by=?,authorized_ms=?,revision=revision+1 WHERE tenant_id=? AND revision=?")
  .bind(input.enabled?1:0,input.threshold_seconds,JSON.stringify(ids),actor.staffId,now,tenant,input.revision);
 const [changed]=await db.batch([write,
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'collector.offline.policy','network','collector',?,? WHERE changes()=1")
  .bind(actor.staffId,tenant,JSON.stringify({enabled:input.enabled,threshold_seconds:input.threshold_seconds,rule_ids:ids})),
  db.prepare(`UPDATE nms_alert_events SET resolved_at=?,delivery_status=CASE WHEN delivery_status='pending' THEN 'disabled' ELSE delivery_status END
  WHERE changes()=1 AND entity_kind='collector_host' AND json_extract(entity_key,'$[0]')=? AND resolved_at IS NULL
  AND (?=0 OR rule_id NOT IN (SELECT value FROM json_each(?)))`).bind(new Date(now).toISOString(),tenant,input.enabled?1:0,JSON.stringify(ids))]);
 if(!changed.meta.changes)fail(409,"The alert policy changed. Refresh before saving.");
 return {success:true,message:"Collector host alert settings saved. The five-minute scheduler records real offline transitions and delivery receipts."};
}
export async function detectCollectorHostOutages(env:CatalogEnv,now:number){
 const result={queued:0,resolved:0};
 if(!Number.isSafeInteger(now)||!await automationSchema(env.DB))return result;
 const db=env.DB,tenant=await installationTenant(env),saved=await policy(db,tenant);
 if(!saved)return result;
 const actor=await automationActor(db,saved.updated_by,saved.authorized_ms);
 const active=saved.enabled===1&&keys(saved.rule_ids).length>0&&actor&&await permitted(env,actor);
 const cutoff=new Date(now-saved.threshold_seconds*1000).toISOString(),stamp=new Date(now).toISOString();
 const resolved=await db.prepare(`UPDATE nms_alert_events AS e SET resolved_at=?,delivery_status=CASE WHEN delivery_status='pending' THEN 'disabled' ELSE delivery_status END
  WHERE e.entity_kind='collector_host' AND json_extract(e.entity_key,'$[0]')=? AND e.resolved_at IS NULL AND (?=0
  OR NOT EXISTS(SELECT 1 FROM collector_hosts h JOIN collector_host_alert_settings c ON c.tenant_id=h.tenant_id
   JOIN nms_alert_rules r ON r.id=e.rule_id LEFT JOIN pops p ON p.id=h.pop_id WHERE h.tenant_id=? AND h.id=json_extract(e.entity_key,'$[1]')
   AND h.enabled=1 AND h.token_hash IS NOT NULL AND h.last_seen_at IS NOT NULL AND julianday(h.last_seen_at)<=julianday(?)
   AND c.enabled=1 AND r.is_enabled=1 AND r.id IN (SELECT value FROM json_each(c.rule_ids))
   AND (r.pop_id IS NULL OR r.pop_id=h.pop_id) AND (r.branch_id IS NULL OR r.branch_id=p.branch_id)))`)
  .bind(stamp,tenant,active?1:0,tenant,cutoff).run();
 result.resolved=Number(resolved.meta.changes??0);
 if(!active)return result;
 const queued=await db.prepare(`INSERT OR IGNORE INTO nms_alert_events(rule_id,device_id,entity_kind,entity_key,severity,message,detected_at,delivery_status)
  SELECT r.id,NULL,'collector_host',json_array(h.tenant_id,h.id),'critical',h.name||': enrolled collector has not checked in for over '||?||' seconds.',?,
   CASE WHEN r.webhook_url IS NULL THEN 'disabled' ELSE 'pending' END
  FROM collector_hosts h JOIN collector_host_alert_settings c ON c.tenant_id=h.tenant_id
  JOIN nms_alert_rules r ON r.id IN (SELECT value FROM json_each(c.rule_ids)) LEFT JOIN pops p ON p.id=h.pop_id
  WHERE h.tenant_id=? AND h.enabled=1 AND h.token_hash IS NOT NULL AND h.last_seen_at IS NOT NULL AND julianday(h.last_seen_at)<=julianday(?)
  AND c.enabled=1 AND c.revision=? AND r.is_enabled=1 AND r.rule_type='device_down' AND r.webhook_url IS NOT NULL AND r.webhook_kind IN ('telegram','whatsapp','generic')
  AND (r.pop_id IS NULL OR r.pop_id=h.pop_id) AND (r.branch_id IS NULL OR r.branch_id=p.branch_id)
  AND NOT EXISTS(SELECT 1 FROM nms_alert_events e WHERE e.rule_id=r.id AND e.entity_kind='collector_host' AND e.entity_key=json_array(h.tenant_id,h.id) AND e.resolved_at IS NULL)
  ORDER BY h.last_seen_at,h.id,r.id LIMIT 100`).bind(saved.threshold_seconds,stamp,tenant,cutoff,saved.revision).run();
 result.queued=Number(queued.meta.changes??0);return result;
}

// A durable at-most-once delivery attempt for host alerts. An uncertain HTTP
// outcome remains claimed for review and never automatically sends twice.
export async function claimCollectorHostAlertDelivery(db:D1Database,tenant:string,id:number,url:string,kind:string|null,now=Date.now()){
 const row=await db.prepare(`INSERT OR IGNORE INTO collector_host_alert_deliveries(alert_id,claimed_ms)
  SELECT e.id,? FROM nms_alert_events e JOIN collector_hosts h ON h.tenant_id=json_extract(e.entity_key,'$[0]') AND h.id=json_extract(e.entity_key,'$[1]')
  JOIN collector_host_alert_settings c ON c.tenant_id=h.tenant_id JOIN nms_alert_rules r ON r.id=e.rule_id
  JOIN staff s ON s.id=c.updated_by LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id LEFT JOIN pops p ON p.id=h.pop_id
  WHERE e.id=? AND h.tenant_id=? AND e.entity_kind='collector_host' AND e.delivery_status='pending' AND e.resolved_at IS NULL
  AND c.enabled=1 AND r.is_enabled=1 AND r.rule_type='device_down' AND r.id IN (SELECT value FROM json_each(c.rule_ids))
  AND r.webhook_url IS ? AND r.webhook_kind IS ? AND r.webhook_kind IN ('telegram','whatsapp','generic')
  AND h.enabled=1 AND h.token_hash IS NOT NULL AND h.last_seen_at IS NOT NULL AND julianday(h.last_seen_at)<=julianday(?)-c.threshold_seconds/86400.0
  AND (r.pop_id IS NULL OR r.pop_id=h.pop_id) AND (r.branch_id IS NULL OR r.branch_id=p.branch_id)
  AND s.role='super_admin' AND s.is_active=1 AND coalesce(a.login_enabled,1)=1 AND coalesce(a.revoked_after_ms,0)<c.authorized_ms
  AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=s.id)`)
  .bind(now,id,tenant,url,kind,new Date(now).toISOString()).run();
 return row.meta.changes===1;
}
export async function finishCollectorHostAlertDelivery(db:D1Database,id:number,success:boolean,now=Date.now()){
 await db.prepare("UPDATE collector_host_alert_deliveries SET status=?,finished_ms=? WHERE alert_id=? AND status='claimed'").bind(success?"sent":"failed",now,id).run();
}
