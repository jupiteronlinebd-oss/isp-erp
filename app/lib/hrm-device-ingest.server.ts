import type {AcceptedPhysicalConnector} from "./hrm-device-connector.server";
import {digestHex} from "./auth.server";
import {attendancePunchDay,readHrmTimeZone,reconcileAttendanceDay} from "./hrm-attendance-reconcile.server";
import {hrmLocalStamp} from "./hrm-punch-state";

type HrmIngestEnv={DB:D1Database};
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const safeEquals=(a:string,b:string)=>{let mismatch=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)mismatch|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return mismatch===0;};

/** Authenticated outbound push endpoint for enrolled ZKTeco/Hikvision connectors. No inbound LAN exposure. */
export async function handleHrmDeviceIngest(request:Request,env:HrmIngestEnv, connector?:AcceptedPhysicalConnector):Promise<Response>{
 if(request.method!=="POST")return json({success:false,error:"POST required"},405);
 const auth=request.headers.get("Authorization")||"",found=/^Bearer ([0-9a-f]{64})$/i.exec(auth);
 if(!found&&!connector)return json({success:false,error:"Unauthorized"},401);
 const uid=connector?.deviceUid??(request.headers.get("X-HRM-Device-Uid")||"").trim();
 if(!uid||uid.length>120)return json({success:false,error:"Device identifier required"},400);
 const device=await env.DB.prepare("SELECT id,device_name,device_uid,vendor,branch_name,location_name,device_token_hash,ingest_enabled FROM hrm_attendance_devices WHERE device_uid=? LIMIT 1").bind(uid).first<{id:number;device_name:string;device_uid:string;vendor:string;branch_name:string|null;location_name:string|null;device_token_hash:string|null;ingest_enabled:number}>();
 const supplied=connector?null:await digestHex(found![1].toLowerCase());
 if(!device||(!connector?(!device.device_token_hash||!safeEquals(supplied!,device.device_token_hash)||device.ingest_enabled!==1||!["ZKTeco","Hikvision"].includes(device.vendor)):
   (device.id!==connector.deviceId||device.vendor==="Mobile GPS"||!await env.DB.prepare(`SELECT 1 FROM biometric_attendance_devices p JOIN nms_connection_tenant t ON t.singleton=1 AND t.tenant_id=p.tenant_id
     WHERE p.tenant_id=? AND p.device_id=? AND p.is_active=1 AND p.revision=? AND p.device_token_hash=?`)
      .bind(connector.tenantId,connector.deviceId,connector.revision,connector.tokenHash).first())))
  return json({success:false,error:"Unauthorized"},401);
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return json({success:false,error:"JSON required"},415);
 const declared=Number(request.headers.get("Content-Length")||0);
 if(declared>8192)return json({success:false,error:"Payload exceeds 8 KiB"},413);
 const raw=await request.text();if(raw.length>8192)return json({success:false,error:"Payload exceeds 8 KiB"},413);
 let input:Record<string,unknown>;try{const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error();input=parsed;}catch{return json({success:false,error:"Invalid event JSON"},400);}
 // Dedicated authenticated connector heartbeat. A punch is not evidence of current hardware reachability.
 // Only an on-premises connector which just probed the PHYSICAL terminal may use this event.
 if(input.event_type==="heartbeat"){
  if(connector)return json({success:false,error:"Use the device connector heartbeat"},400);
  const reachable=input.device_reachable,probeAt=input.probed_at,method=input.probe_method;
  if(typeof reachable!=="boolean"||typeof probeAt!=="string"||!["tcp_connect","api_handshake","device_protocol"].includes(String(method)))
   return json({success:false,error:"Heartbeat requires device_reachable boolean, probed_at ISO timestamp, and physical probe_method"},400);
  const parsedAt=Date.parse(probeAt),now=Date.now();
  if(!/T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,3})?(Z|[+-][0-9]{2}:[0-9]{2})$/.test(probeAt)||!Number.isFinite(parsedAt)||now-parsedAt>120000||parsedAt>now+30000)
   return json({success:false,error:"Device probe must be timestamped within the last two minutes"},400);
  const probeIso=new Date(parsedAt).toISOString(),online=reachable?1:0;
  const previous=await env.DB.prepare("SELECT last_probe_at,last_probe_online FROM hrm_attendance_devices WHERE id=?").bind(device.id).first<{last_probe_at:string|null;last_probe_online:number|null}>();
  if(previous?.last_probe_at&&previous.last_probe_at>probeIso)return json({success:false,error:"Out-of-order heartbeat probe rejected"},409);
  const changed=previous?.last_probe_online===null||previous?.last_probe_online===undefined||Number(previous.last_probe_online)!==online;
  const updated=await env.DB.prepare("UPDATE hrm_attendance_devices SET last_heartbeat_at=datetime('now'),last_probe_at=?,last_probe_online=?,status=?,last_state_change_at=CASE WHEN last_probe_online IS NULL OR last_probe_online<>? THEN datetime('now') ELSE last_state_change_at END,last_error=CASE WHEN ?=1 THEN NULL ELSE 'Physical device unreachable in connector probe' END,updated_at=datetime('now') WHERE id=? AND ingest_enabled=1 AND (last_probe_at IS NULL OR last_probe_at<=?)")
   .bind(probeIso,online,reachable?"active":"offline",online,online,device.id,probeIso).run();
  if(Number(updated.meta?.changes||0)!==1)return json({success:false,error:"Older heartbeat or disabled connector"},409);
  if(changed){
   await env.DB.prepare("INSERT OR IGNORE INTO hrm_device_status_events(device_id,reported_online,probed_at,reason) VALUES(?,?,?,?)")
    .bind(device.id,online,probeIso,reachable?"verified_probe":"connector_probe_failed").run();
  }
  return json({success:true,event_type:"heartbeat",device_online:reachable,probe_method:method,received_at:new Date().toISOString(),recommended_interval_seconds:60});
 }
 if(input.event_type!==undefined&&input.event_type!=="attendance")return json({success:false,error:"Unsupported HRM device event_type"},400);
 const eventId=typeof input.external_event_id==="string"?input.external_event_id.trim():"",
  externalId=typeof input.external_employee_id==="string"?input.external_employee_id.trim():"",
  punch=input.punch_type,at=input.occurred_at;
 if(!eventId||eventId.length>120||!externalId||externalId.length>80||!["check_in","check_out","break_start","break_end"].includes(String(punch))||typeof at!=="string"||!/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(at))
  return json({success:false,error:"Required: external_event_id, external_employee_id, punch_type, ISO timestamp with timezone"},400);
 const time=Date.parse(at),now=Date.now();
 if(!Number.isFinite(time)||time>now+120000||time<now-31*86400000)
  return json({success:false,error:"Device event timestamp outside permitted 31-day window"},400);
 const mapping=await (connector?env.DB.prepare(`SELECT m.staff_id,s.is_active FROM hrm_device_employee_mappings m JOIN staff s ON s.id=m.staff_id
  JOIN hrm_biometric_staff_ids k ON k.staff_id=m.staff_id AND k.device_user_id=m.external_employee_id AND k.tenant_id=?
  JOIN biometric_attendance_devices p ON p.device_id=m.device_id AND p.tenant_id=k.tenant_id
  WHERE m.device_id=? AND m.external_employee_id=? AND (p.assigned_branch_id IS NULL OR EXISTS(
   SELECT 1 FROM staff_branch_scopes a WHERE a.staff_id=m.staff_id AND a.branch_id=p.assigned_branch_id))`).bind(connector.tenantId,device.id,externalId):
  env.DB.prepare("SELECT m.staff_id,s.is_active FROM hrm_device_employee_mappings m JOIN staff s ON s.id=m.staff_id WHERE m.device_id=? AND m.external_employee_id=?").bind(device.id,externalId)).first<{staff_id:number;is_active:number}>();
 if(!mapping||mapping.is_active!==1)return json({success:false,error:"Device employee ID not mapped to an active staff record"},422);
 const duplicate=await env.DB.prepare("SELECT id,processing_status FROM hrm_attendance_events WHERE device_id=? AND external_event_id=? LIMIT 1").bind(device.id,eventId).first<{id:number;processing_status:string}>();
 if(duplicate)return json({success:true,duplicate:true,event_id:duplicate.id,processing_status:duplicate.processing_status});
 const timezone=await readHrmTimeZone(env.DB);
 const day=await attendancePunchDay(env.DB,mapping.staff_id,String(punch),time,timezone);
 const earlierOpen=punch==="check_in"&&await attendancePunchDay(env.DB,mapping.staff_id,"check_out",time,timezone)!==day;
 const locked=await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(mapping.staff_id,day.slice(0,7)).first();
 const manualConflict=await env.DB.prepare("SELECT id FROM employee_attendance WHERE staff_id=? AND date=? AND lower(status) IN ('absent','leave','on_leave') LIMIT 1").bind(mapping.staff_id,day).first();
 const status=locked||manualConflict||earlierOpen?"pending":"processed";
 const when=hrmLocalStamp(time,timezone);
 const metadata=JSON.stringify({attendance_work_date:day,device_uid:device.device_uid,device_name:device.device_name,branch_name:device.branch_name,location_name:device.location_name,external_employee_id:externalId,verification:connector?"tenant_bound_physical_connector":"enrolled_outbound_bearer",...(connector?{punch_source:"BIOMETRIC_DEVICE",device_connector_id:device.id}:{}),received_at:new Date().toISOString(),note:status==="pending"?"Requires HR review: payroll locked, attendance status conflict, or prior shift remains open":undefined});
 let result;
 try{
  const source=connector&&!["ZKTeco","Hikvision"].includes(device.vendor)?"BIOMETRIC_DEVICE":device.vendor;
  const values=[device.id,eventId,mapping.staff_id,when,punch,source,metadata,status];
  result=await (connector?env.DB.prepare(`INSERT INTO hrm_attendance_events(device_id,external_event_id,staff_id,occurred_at,punch_type,source,raw_payload_json,processing_status)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM biometric_attendance_devices p
      JOIN nms_connection_tenant t ON t.singleton=1 AND t.tenant_id=p.tenant_id
      JOIN hrm_biometric_staff_ids k ON k.tenant_id=p.tenant_id AND k.staff_id=? AND k.device_user_id=?
      JOIN hrm_device_employee_mappings m ON m.device_id=p.device_id AND m.external_employee_id=k.device_user_id AND m.staff_id=k.staff_id
      JOIN staff s ON s.id=m.staff_id AND s.is_active=1
      WHERE p.tenant_id=? AND p.device_id=? AND p.revision=? AND p.device_token_hash=? AND p.is_active=1
       AND (p.assigned_branch_id IS NULL OR EXISTS(SELECT 1 FROM staff_branch_scopes a WHERE a.staff_id=s.id AND a.branch_id=p.assigned_branch_id)))`)
    .bind(...values,mapping.staff_id,externalId,connector.tenantId,device.id,connector.revision,connector.tokenHash):
   env.DB.prepare("INSERT INTO hrm_attendance_events(device_id,external_event_id,staff_id,occurred_at,punch_type,source,raw_payload_json,processing_status) VALUES(?,?,?,?,?,?,?,?)").bind(...values)).run();
  if(connector&&Number(result.meta?.changes)!==1)return json({success:false,error:"Connector authorization or mapping changed"},401);
 }catch{
  const again=await env.DB.prepare("SELECT id,processing_status FROM hrm_attendance_events WHERE device_id=? AND external_event_id=?").bind(device.id,eventId).first<{id:number;processing_status:string}>();
  if(again)return json({success:true,duplicate:true,event_id:again.id,processing_status:again.processing_status});
  return json({success:false,error:"Could not persist device punch"},500);
 }
 const reconciliation=status==="processed"?await reconcileAttendanceDay(env.DB,mapping.staff_id,day,timezone):{reconciled:false,needsReview:true};
 await env.DB.batch([
  env.DB.prepare("UPDATE hrm_attendance_devices SET last_sync_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND ingest_enabled=1").bind(device.id),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'hrm.device.punch.ingest','hrm','attendance_event',?,?)").bind(String(result.meta.last_row_id||eventId),JSON.stringify({device_id:device.id,staff_id:mapping.staff_id,event_id:eventId,source:device.vendor,occurred_at:when,day,processing_status:status,reconciliation}))
 ]);
 return json({success:true,event_id:result.meta.last_row_id,processing_status:status,attendance_day:day,reconciled:reconciliation.reconciled,requires_review:status!=="processed"||Boolean("needsReview" in reconciliation && reconciliation.needsReview)},status==="pending"?202:201);
}
