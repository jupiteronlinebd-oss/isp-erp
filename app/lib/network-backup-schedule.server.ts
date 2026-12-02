import {digestHex,hasPermission,type StaffSession} from "./auth.server";
import {featureEnabled} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import {deviceContext} from "./device-workspace.server";
import {networkBackupAction,networkBackupBoard,type NetworkBackupEnv} from "./network-config-backup.server";
import {collectionPermitted,collectionDeviceSql} from "./collector-policy.server";
import {automationActor,automationSchema} from "./collector-automation-auth.server";
import {enqueueScheduledFrozenRouterExport,frozenIngressEnabled,type FrozenIngestEnv} from "../../workers/lib/mikrotik-frozen-ingest";

export type ScheduledBackupEnv=NetworkBackupEnv&FrozenIngestEnv;
type Family="mikrotik"|"device";
type Schedule={tenant_id:string;family:Family;device_id:number;enabled:number;interval_minutes:number;respect_collection_pause:number;requested_by:number;authorized_ms:number;revision:number;next_due_ms:number;last_run_id:string|null;last_status?:string|null;last_capture_id?:string|null;error_code?:string|null};
const fail=(status:number,message:string):never=>{throw Response.json({success:false,error:message},{status,headers:{"Cache-Control":"private, no-store"}})};
const mayManage=(actor:StaffSession)=>["admin","super_admin"].includes(actor.role)&&hasPermission(actor,"backup.manage");
function routerRequest(env:ScheduledBackupEnv){
 try{const request=new Request(new URL("/api/backup-settings",env.ERP_FROZEN_V7_INGEST_ORIGIN));return frozenIngressEnabled(env,request)?request:null;}catch{return null;}
}
async function candidates(env:ScheduledBackupEnv,actor:StaffSession){
 const scope=await deviceContext(env,actor);
 if(!scope.access.head||scope.disabled.includes("action.export"))return [];
 const board=await networkBackupBoard(env,actor);
 if(!board.available||!board.storageReady)return [];
 const verified=(await env.DB.prepare(`SELECT DISTINCT q.device_id,q.vendor_key,q.profile_revision FROM network_config_backup_requests q
 JOIN nms_agent_registrations a ON a.id=q.agent_id AND a.is_active=1 JOIN nms_agent_device_map m ON m.agent_id=a.id AND m.device_id=q.device_id
 WHERE q.tenant_id=? AND q.source_kind='collector' AND q.status='completed' AND q.receipt_json IS NOT NULL AND ${collectionDeviceSql("collector","a.id")}`).bind(scope.tenant).all<{device_id:number;vendor_key:string;profile_revision:number}>()).results;
 const devices:{family:Family;device_id:number;name:string;kind:string}[]=board.devices.filter(d=>d.canCapture&&board.profiles.some(p=>p.enabled&&p.source_kind==="collector"&&p.vendor_key===d.vendor_key&&verified.some(v=>v.device_id===d.id&&v.vendor_key===p.vendor_key&&v.profile_revision===p.revision)))
 .map(d=>({family:"device",device_id:d.id,name:d.name,kind:d.family}));
 if(routerRequest(env)&&hasPermission(actor,"network.mikrotik.manage")){
  const present=await env.DB.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('mikrotik_v7_identity_locks','mikrotik_v7_export_requests','mikrotik_router_agent_tokens')").first<{n:number}>();
  if(present?.n===3){
   const routers=(await env.DB.prepare(`SELECT r.id,r.name,r.branch_id,r.pop_id FROM erp_mikrotik_routers r
    JOIN mikrotik_v7_identity_locks l ON l.router_id=r.id AND l.tenant_id=? WHERE r.is_active=1
    AND l.bound_at_ms IS NOT NULL AND l.serial_kind=l.expected_serial_kind
    AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=r.id AND t.is_active=1)
    AND (r.connection_mode='router_agent' OR (l.mode='hybrid' AND EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1)))
    AND EXISTS(SELECT 1 FROM mikrotik_v7_export_requests q WHERE q.tenant_id=l.tenant_id AND q.router_id=r.id AND q.status='stored' AND q.receipt_json IS NOT NULL)
    ORDER BY r.name,r.id LIMIT 500`).bind(scope.tenant).all<{id:number;name:string;branch_id:number|null;pop_id:number|null}>()).results;
   devices.push(...routers.filter(r=>scope.grant("mikrotik","view",r)&&scope.grant("mikrotik","edit",r)).map(r=>({family:"mikrotik" as const,device_id:r.id,name:r.name,kind:"router"})));
  }
 }
 return devices;
}
async function ready(env:ScheduledBackupEnv){
 return await featureEnabled(env,"network_config_backup")&&await featureEnabled(env,"network_device_workspace")&&await automationSchema(env.DB);
}
export async function backupScheduleBoard(env:ScheduledBackupEnv,actor:StaffSession){
 if(!hasPermission(actor,"backup.view"))fail(403,"Backup view permission required.");
 if(!await ready(env))return {available:false as const,message:"Automatic device backup is off or its migration is unavailable."};
 const tenant=await installationTenant(env),scope=await deviceContext(env,actor);
 if(!scope.access.head)fail(403,"Installation backup administrator required.");
 const rows=(await env.DB.prepare(`SELECT s.*,r.status last_status,r.capture_id last_capture_id,r.error_code FROM network_config_backup_schedules s
 LEFT JOIN network_config_backup_schedule_runs r ON r.id=s.last_run_id WHERE s.tenant_id=? ORDER BY s.family,s.device_id LIMIT 500`).bind(tenant).all<Schedule>()).results;
 return {available:true as const,canManage:mayManage(actor),devices:await candidates(env,actor),schedules:rows,
  checked_every_minutes:5,requires_verified_capture:true,respect_collection_pause:true};
}
export async function saveBackupSchedule(env:ScheduledBackupEnv,actor:StaffSession,input:Record<string,unknown>,now=Date.now()){
 if(!mayManage(actor))fail(403,"Backup management permission required.");
 if(input.tenant_id!==undefined||!['mikrotik','device'].includes(String(input.family))||!Number.isSafeInteger(input.device_id)||Number(input.device_id)<1||
  typeof input.enabled!=="boolean"||!Number.isSafeInteger(input.interval_minutes)||Number(input.interval_minutes)<60||Number(input.interval_minutes)>10080||
  !Number.isSafeInteger(input.revision)||Number(input.revision)<0||input.respect_collection_pause!==true)fail(400,"Invalid device backup schedule.");
 if(!await ready(env))fail(409,"Automatic device backup is off or its migration is unavailable.");
 const tenant=await installationTenant(env),scope=await deviceContext(env,actor);
 if(!scope.access.head)fail(403,"Installation backup administrator required.");
 const eligible=(await candidates(env,actor)).some(d=>d.family===input.family&&d.device_id===input.device_id);
 const old=await env.DB.prepare(`SELECT s.*,r.status last_status FROM network_config_backup_schedules s LEFT JOIN network_config_backup_schedule_runs r ON r.id=s.last_run_id
 WHERE s.tenant_id=? AND s.family=? AND s.device_id=?`).bind(tenant,input.family,input.device_id).first<Schedule>();
 if(input.enabled&&!eligible)fail(409,"A verified capture, active enrolled transport, enabled collector profile and private storage are required.");
 if(input.enabled&&["claimed","review"].includes(old?.last_status||""))fail(409,"The previous scheduled request requires administrator review; it cannot be replayed.");
 if(!old&&!input.enabled)fail(404,"Schedule unavailable.");
 const revision=Number(input.revision),args=[tenant,input.family,input.device_id,Number(input.enabled),input.interval_minutes,actor.staffId,now,now+Number(input.interval_minutes)*60000];
 const statement=revision===0?env.DB.prepare(`INSERT OR IGNORE INTO network_config_backup_schedules(tenant_id,family,device_id,enabled,interval_minutes,requested_by,authorized_ms,next_due_ms) VALUES(?,?,?,?,?,?,?,?)`).bind(...args):
  env.DB.prepare(`UPDATE network_config_backup_schedules SET enabled=?,interval_minutes=?,requested_by=?,authorized_ms=?,next_due_ms=?,revision=revision+1
   WHERE tenant_id=? AND family=? AND device_id=? AND revision=?`).bind(input.enabled?1:0,input.interval_minutes,actor.staffId,now,now+Number(input.interval_minutes)*60000,tenant,input.family,input.device_id,revision);
 const [write]=await env.DB.batch([statement,env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 SELECT ?,'network.backup.schedule','backup','device_schedule',?,? WHERE changes()=1`).bind(actor.staffId,input.family+":"+input.device_id,JSON.stringify({tenant,enabled:input.enabled,interval_minutes:input.interval_minutes,respect_collection_pause:true}))]);
 if(!write.meta.changes)fail(409,"The schedule changed. Refresh before saving.");
 return {success:true,message:"Device backup schedule saved. Requests run on the five-minute scheduler; stored receipts confirm completion."};
}
export async function runNetworkBackupSchedules(env:ScheduledBackupEnv,now:number){
 const result={checked:0,queued:0,skipped:0,review:0};
 if(!Number.isSafeInteger(now)||!await ready(env))return result;
 const tenant=await installationTenant(env),db=env.DB;
 await db.prepare("UPDATE network_config_backup_schedule_runs SET status='review',error_code='interrupted_request',finished_ms=? WHERE tenant_id=? AND status='claimed' AND claimed_ms<?").bind(now,tenant,now-15*60000).run();
 const due=(await db.prepare(`SELECT s.* FROM network_config_backup_schedules s LEFT JOIN network_config_backup_schedule_runs r ON r.id=s.last_run_id
 WHERE s.tenant_id=? AND s.enabled=1 AND s.next_due_ms<=? AND (r.status IS NULL OR r.status NOT IN ('claimed','review')) ORDER BY s.next_due_ms,s.family,s.device_id LIMIT 4`).bind(tenant,now).all<Schedule>()).results;
 for(const schedule of due){
  result.checked++;
  const hash=await digestHex(JSON.stringify([tenant,schedule.family,schedule.device_id,schedule.revision,schedule.next_due_ms]));
  const id=hash.slice(0,8)+"-"+hash.slice(8,12)+"-5"+hash.slice(13,16)+"-8"+hash.slice(17,20)+"-"+hash.slice(20,32);
  const [claim]=await db.batch([db.prepare(`INSERT OR IGNORE INTO network_config_backup_schedule_runs(id,tenant_id,family,device_id,schedule_revision,due_ms,claimed_ms,status)
   SELECT ?,tenant_id,family,device_id,revision,next_due_ms,?,'claimed' FROM network_config_backup_schedules
   WHERE tenant_id=? AND family=? AND device_id=? AND enabled=1 AND revision=? AND next_due_ms=?`).bind(id,now,tenant,schedule.family,schedule.device_id,schedule.revision,schedule.next_due_ms),
   db.prepare(`UPDATE network_config_backup_schedules SET last_run_id=?,next_due_ms=? WHERE tenant_id=? AND family=? AND device_id=? AND revision=? AND changes()=1`)
   .bind(id,now+schedule.interval_minutes*60000,tenant,schedule.family,schedule.device_id,schedule.revision)]);
  if(!claim.meta.changes)continue;
  let status="skipped",error="not_authorized",captureId:string|null=null;
  try{
   const actor=await automationActor(db,schedule.requested_by,schedule.authorized_ms);
   if(actor&&mayManage(actor)&&await installationTenant(env)===tenant){
    const eligible=(await candidates(env,actor)).some(d=>d.family===schedule.family&&d.device_id===schedule.device_id);
    const paused=!await collectionPermitted(db,[[schedule.family==="mikrotik"?"inventory":"device",schedule.device_id]]);
    const active=await db.prepare("SELECT 1 FROM network_config_backup_schedules WHERE tenant_id=? AND family=? AND device_id=? AND enabled=1 AND revision=? AND last_run_id=?").bind(tenant,schedule.family,schedule.device_id,schedule.revision,id).first();
    if(!active)error="schedule_changed";
    else if(paused)error="collection_paused";
    else if(!eligible)error="capture_not_ready";
    else{
     const request=routerRequest(env);
     const response=schedule.family==="device"?await networkBackupAction(env,actor,{intent:"network-request",device_id:schedule.device_id,request_id:id},id):
      request?await enqueueScheduledFrozenRouterExport(env,request,actor,schedule.device_id,id,schedule.authorized_ms):null;
     if(!response){error="router_transport_unavailable";}
     else{const body=await response.json() as {success?:boolean;id?:string;request_id?:string};
      if(response.ok&&body.success){status="queued";error="";captureId=body.id??body.request_id??id;result.queued++;}
      else{status=response.status>=500?"review":"skipped";error=response.status>=500?"request_outcome_unverified":"capture_rejected";}}
    }
   }
  }catch(cause){status=cause instanceof Response&&cause.status<500?"skipped":"review";error=status==="review"?"request_outcome_unverified":"capture_rejected";}
  if(status==="review")result.review++;else if(status!=="queued")result.skipped++;
  await db.prepare("UPDATE network_config_backup_schedule_runs SET status=?,capture_id=?,error_code=?,finished_ms=? WHERE tenant_id=? AND id=? AND status='claimed'").bind(status,captureId,error||null,now,tenant,id).run();
 }
 return result;
}
