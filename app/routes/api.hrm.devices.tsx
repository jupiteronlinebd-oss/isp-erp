import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {hrmDeviceHealth} from "../lib/hrm-device-status";
function allowed(session:any, permission:string){return session.role==="admin"||session.role==="super_admin"||hasPermission(session,permission);}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.devices.view"))return Response.json({success:false,error:"HRM device view permission required"},{status:403});
 const isAdmin=session.role==="admin"||session.role==="super_admin";
 const {results}=await env.DB.prepare("SELECT d.id,d.device_name,d.vendor,COALESCE(d.vendor_label,d.vendor) AS vendor_label,d.model,d.firmware_version,d.adapter_code,d.serial_number,d.device_uid,d.branch_name,d.location_name,d.connection_mode,d.status,d.ingest_enabled,d.last_sync_at,d.last_heartbeat_at,d.last_probe_at,d.last_probe_online,d.last_state_change_at,d.last_error,d.created_at,a.protocol_name,a.implementation_status AS adapter_status FROM hrm_attendance_devices d LEFT JOIN hrm_device_adapters a ON a.adapter_code=d.adapter_code WHERE (?=1 OR EXISTS (SELECT 1 FROM branches b JOIN staff_branch_scopes scope ON scope.branch_id=b.id WHERE scope.staff_id=? AND lower(trim(b.name))=lower(trim(d.branch_name)))) ORDER BY d.device_name LIMIT 1000").bind(isAdmin?1:0,session.staffId).all<any>();
 const devices=(results||[]).map(d=>({...d,...hrmDeviceHealth(d)}));
 const counts={online:0,offline:0,pending:0,disabled:0,not_applicable:0};
 for(const d of devices){const k=d.connection_status as keyof typeof counts;if(k in counts)counts[k]++;}
 return Response.json({success:true,devices,counts,heartbeat_interval_seconds:60,offline_after_seconds:180,note:"Online requires a fresh authenticated connector heartbeat with a successful real-device probe. Attendance punches alone cannot prove current network reachability."},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.devices.manage"))return Response.json({success:false,error:"HRM device management permission required"},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 const name=typeof body?.device_name==="string"?body.device_name.trim().slice(0,100):"";
 const vendorLabel=typeof body?.vendor==="string"?body.vendor.trim().slice(0,80):"";
 const knownVendors=["ZKTeco","Hikvision","Mobile GPS"];
 const vendor=knownVendors.includes(vendorLabel)?vendorLabel:"Other";
 const adapterCode=typeof body?.adapter_code==="string"?body.adapter_code.trim().slice(0,80):"";
 const firmware=typeof body?.firmware_version==="string"?body.firmware_version.trim().slice(0,80):"";
 const uid=typeof body?.device_uid==="string"?body.device_uid.trim().slice(0,120):"";
 const model=typeof body?.model==="string"?body.model.trim().slice(0,100):"";
 const serial=typeof body?.serial_number==="string"?body.serial_number.trim().slice(0,120):"";
 const branch=typeof body?.branch_name==="string"?body.branch_name.trim().slice(0,100):"";
 const location=typeof body?.location_name==="string"?body.location_name.trim().slice(0,150):"";
 if(!name||!uid||!vendorLabel)return Response.json({success:false,error:"Device name, vendor/brand and unique Device ID are required."},{status:400});
 if(vendorLabel==="Shared Kiosk"&&session.role!=="admin"&&session.role!=="super_admin")return Response.json({success:false,error:"Shared kiosk registration requires Admin."},{status:403});
 if(session.role!=="admin"&&session.role!=="super_admin"){
  if(!branch)return Response.json({success:false,error:"Choose an assigned branch for this device"},{status:400});
  const authorized=await env.DB.prepare("SELECT 1 AS ok FROM staff_branch_scopes scope JOIN branches b ON b.id=scope.branch_id WHERE scope.staff_id=? AND lower(trim(b.name))=lower(trim(?)) LIMIT 1").bind(session.staffId,branch).first();
  if(!authorized)return Response.json({success:false,error:"This device branch is outside your permitted scope"},{status:403});
 }
 if(adapterCode){const adapter=await env.DB.prepare("SELECT adapter_code FROM hrm_device_adapters WHERE adapter_code=? AND is_enabled=1").bind(adapterCode).first();if(!adapter)return Response.json({success:false,error:"Selected device adapter is not registered or enabled."},{status:400});}
 try{
  const inserted=await env.DB.prepare("INSERT INTO hrm_attendance_devices(device_name,vendor,vendor_label,model,firmware_version,adapter_code,serial_number,device_uid,branch_name,location_name,connection_mode,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?)").bind(name,vendor,vendorLabel,model||null,firmware||null,adapterCode||null,serial||null,uid,branch||null,location||null,vendor==="Mobile GPS"||vendorLabel==="Shared Kiosk"?"mobile_gps":"on_premise_agent",session.staffId).run();
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.device.register','hrm','attendance_device',?,?)").bind(session.staffId,String(inserted.meta.last_row_id||uid),JSON.stringify({device_uid:uid,vendor,device_name:name,branch_name:branch||null,ingest_enabled:false})).run();
  return Response.json({success:true,message:"Device registered as Pending. Online/Offline status needs a verified on-premises physical-device probe; no inbound LAN access is opened."});
 }catch(error){return Response.json({success:false,error:"Device ID already exists or could not be saved."},{status:409});}
}
