import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {digestHex,getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const id=(v:unknown)=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
const admin=(s:{role:string})=>s.role==="admin"||s.role==="super_admin";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s)&&!hasPermission(s,"hrm.devices.enroll"))return json({success:false,error:"Device enrollment permission required"},403);
 const deviceId=id(new URL(request.url).searchParams.get("device_id"));
 if(!deviceId)return json({success:false,error:"Device ID required"},400);
 const device=await env.DB.prepare("SELECT id,device_name,vendor,device_uid,status,ingest_enabled,last_sync_at,CASE WHEN device_token_hash IS NOT NULL THEN 1 ELSE 0 END AS token_registered FROM hrm_attendance_devices WHERE id=?").bind(deviceId).first();
 if(!device)return json({success:false,error:"Unknown device"},404);
 if(!admin(s)){
  const scoped=await env.DB.prepare("SELECT 1 AS allowed FROM hrm_attendance_devices d JOIN branches b ON b.name=d.branch_name JOIN staff_branch_scopes sc ON sc.branch_id=b.id WHERE d.id=? AND sc.staff_id=? LIMIT 1").bind(deviceId,s.staffId).first();
  if(!scoped)return json({success:false,error:"Device outside authorized Branch scope"},403);
 }
 const {results}=await env.DB.prepare("SELECT m.external_employee_id,m.staff_id,s.name AS staff_name FROM hrm_device_employee_mappings m JOIN staff s ON s.id=m.staff_id WHERE m.device_id=? ORDER BY s.name").bind(deviceId).all();
 const staff=await env.DB.prepare("SELECT s.id,s.name,s.department FROM staff s WHERE s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes viewer JOIN staff_branch_scopes member ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE viewer.staff_id=? AND member.staff_id=s.id)) ORDER BY s.name LIMIT 500").bind(admin(s)?1:0,s.staffId).all();
 return json({success:true,device,mappings:results||[],staff:staff.results||[],note:"Connector tokens are returned once on rotation; the stored value is SHA-256 only."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Origin mismatch"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s)&&!hasPermission(s,"hrm.devices.enroll"))return json({success:false,error:"Device enrollment permission required"},403);
 let b:Record<string,unknown>;
 try{const v=await request.json();if(!v||typeof v!=="object"||Array.isArray(v))throw Error();b=v as Record<string,unknown>;}catch{return json({success:false,error:"JSON object required"},400);}
 const deviceId=id(b.device_id),op=b.operation;
 if(!deviceId)return json({success:false,error:"Valid device ID required"},400);
 const device=await env.DB.prepare("SELECT id,vendor,device_name,device_uid,status,ingest_enabled FROM hrm_attendance_devices WHERE id=?").bind(deviceId).first<{id:number;vendor:string;device_name:string;device_uid:string;status:string;ingest_enabled:number}>();
 if(!device)return json({success:false,error:"Device not found"},404);
 let physical:{tenant_id:string;assigned_branch_id:number|null}|null=null;
 if(op==="map"){
  physical=await env.DB.prepare(`SELECT p.tenant_id,p.assigned_branch_id FROM biometric_attendance_devices p JOIN nms_connection_tenant t
   ON t.singleton=1 AND t.tenant_id=p.tenant_id WHERE p.device_id=?`).bind(deviceId).first<{tenant_id:string;assigned_branch_id:number|null}>()
   .catch(error=>{if(!/no such table.*biometric_attendance_devices/i.test(String(error)))throw error;return null;});
 }
 if(!["ZKTeco","Hikvision"].includes(device.vendor)&&!physical)return json({success:false,error:"Register a supported secure physical connector before mapping"},400);
 const scope=admin(s)?true:Boolean(await env.DB.prepare("SELECT 1 AS ok FROM staff_branch_scopes sc JOIN hrm_attendance_devices d ON sc.branch_id=(SELECT id FROM branches WHERE name=d.branch_name LIMIT 1) WHERE sc.staff_id=? AND d.id=? LIMIT 1").bind(s.staffId,deviceId).first());
 if(!scope)return json({success:false,error:"Device outside authorized Branch scope"},403);
 if(op==="map"){
  const staffId=id(b.staff_id),external=typeof b.external_employee_id==="string"?b.external_employee_id.trim():"";
  if(!staffId||!external||external.length>80)return json({success:false,error:"Staff ID and external employee ID (max 80 chars) required"},400);
  const staff=await env.DB.prepare("SELECT id,is_active FROM staff WHERE id=?").bind(staffId).first<{id:number;is_active:number}>();
  if(!staff||Number(staff.is_active)!==1)return json({success:false,error:"Only active staff can be mapped"},409);
  const staffScoped=admin(s)?true:Boolean(await env.DB.prepare("SELECT 1 AS ok FROM staff_branch_scopes a JOIN staff_branch_scopes b ON a.branch_id=b.branch_id AND (a.pop_id IS NULL OR a.pop_id=b.pop_id) WHERE a.staff_id=? AND b.staff_id=? LIMIT 1").bind(s.staffId,staffId).first());
  if(!staffScoped)return json({success:false,error:"Staff not in assigned Branch scope"},403);
  if(physical&&(!admin(s)||!/^\d{1,32}$/.test(external)))return json({success:false,error:"Secure device mapping requires a tenant administrator and a numeric machine ID"},403);
  if(physical?.assigned_branch_id&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=?").bind(staffId,physical.assigned_branch_id).first())return json({success:false,error:"Staff outside the connector branch"},403);
  const map=env.DB.prepare("INSERT INTO hrm_device_employee_mappings(device_id,external_employee_id,staff_id,created_by) VALUES(?,?,?,?) ON CONFLICT(device_id,external_employee_id) DO UPDATE SET staff_id=excluded.staff_id,created_by=excluded.created_by,created_at=datetime('now')").bind(deviceId,external,staffId,s.staffId);
  try{
   if(physical)await env.DB.batch([
    env.DB.prepare("INSERT INTO hrm_biometric_staff_ids(tenant_id,staff_id,device_user_id) VALUES(?,?,?) ON CONFLICT(tenant_id,staff_id) DO UPDATE SET device_user_id=excluded.device_user_id").bind(physical.tenant_id,staffId,external),
    map,
   ]);
   else await map.run();
  }
  catch{return json({success:false,error:"Duplicate device employee mapping: one external ID and one staff record per device"},409);}
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.device.map','hrm','attendance_device',?,?)").bind(s.staffId,String(deviceId),JSON.stringify({external_employee_id:external,staff_id:staffId})).run();
  return json({success:true,message:"Device employee mapping saved"});
 }
 if(op==="rotate_token"){
  const bytes=crypto.getRandomValues(new Uint8Array(32)),token=Array.from(bytes,v=>v.toString(16).padStart(2,"0")).join("");
  const hashed=await digestHex(token);
  await env.DB.prepare("UPDATE hrm_attendance_devices SET device_token_hash=?,ingest_enabled=0,status='pending',updated_at=datetime('now') WHERE id=?").bind(hashed,deviceId).run();
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.device.token.rotate','hrm','attendance_device',?,?)").bind(s.staffId,String(deviceId),JSON.stringify({token_rotated:true,ingest_enabled:false})).run();
  return json({success:true,message:"Store this token securely now. It cannot be shown again. Enable ingestion after testing the connector.",token});
 }
 if(op==="set_ingest"){
  if(typeof b.enabled!=="boolean")return json({success:false,error:"Enabled must be true/false"},400);
  if(b.enabled){const row=await env.DB.prepare("SELECT device_token_hash FROM hrm_attendance_devices WHERE id=?").bind(deviceId).first<{device_token_hash:string|null}>();
   if(!row?.device_token_hash)return json({success:false,error:"Generate a connector token before enabling ingestion"},409);
   const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM hrm_device_employee_mappings WHERE device_id=?").bind(deviceId).first<{n:number}>();
   if(!count?.n)return json({success:false,error:"Map at least one employee to the device before enabling"},409);
  }
  await env.DB.prepare("UPDATE hrm_attendance_devices SET ingest_enabled=?,status=CASE WHEN ?=1 THEN 'pending' ELSE 'disabled' END,updated_at=datetime('now') WHERE id=?").bind(b.enabled?1:0,b.enabled?1:0,deviceId).run();
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.device.ingest.toggle','hrm','attendance_device',?,?)").bind(s.staffId,String(deviceId),JSON.stringify({ingest_enabled:b.enabled})).run();
  return json({success:true,message:b.enabled?"Connector ingest enabled. Device remains Pending until a verified punch arrives.":"Connector ingest disabled."});
 }
 return json({success:false,error:"Unknown operation"},400);
}
