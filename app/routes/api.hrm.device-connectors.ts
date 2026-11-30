import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,digestHex,type AuthEnv} from "../lib/auth.server";
import {attendanceConnectorScope,connectorEndpoint,serialValid,type ConnectorEnv} from "../lib/hrm-device-connector.server";
const admin=(role:string)=>role==="admin"||role==="super_admin";
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
const fail=(error:string,status:number)=>json({success:false,error},status);
const kinds=["ZKTECO_ADMS","HIKVISION_ISAPI","LAN_COLLECTOR_PULL","GENERIC_WEBHOOK"];
const settings=(origin:string,token?:string)=>({
 adms:origin+"/iclock/cdata",adms_poll:origin+"/iclock/getrequest",webhook:origin+connectorEndpoint,
 ...(token?{adms_tokenized:origin+"/iclock/cdata/"+token,adms_poll_tokenized:origin+"/iclock/getrequest/"+token}:{})
});
const safeId=(id:unknown):id is number=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0;
async function identity(request:Request,env:AuthEnv&ConnectorEnv){
 const viewer=await getStaffSession(env,request,false,{throwOnError:true});
 if(!viewer)return {error:fail("Authentication required",401)};
 if(!admin(viewer.role))return {error:fail("Tenant administrator required",403)};
 const scope=await attendanceConnectorScope(env,request);
 if(!scope)return {error:fail("This Worker is not configured for the verified attendance connector origin.",503)};
 return {viewer,scope,canManage:hasPermission(viewer,"hrm.devices.manage")&&hasPermission(viewer,"hrm.devices.enroll")};
}
export async function loader({request,context}:LoaderFunctionArgs){
 if(request.method!=="GET")return fail("GET required",405);
 try{
  const env=context.cloudflare.env as AuthEnv&ConnectorEnv, auth=await identity(request,env);
  if(auth.error)return auth.error;
  if(!hasPermission(auth.viewer,"hrm.devices.view"))return fail("Device view permission required",403);
  const {tenant,origin}=auth.scope;
  const [dev,branch]=await Promise.all([env.DB.prepare(`SELECT d.id,d.device_name,d.device_uid,d.vendor,COALESCE(p.device_serial_number,d.serial_number) AS serial_number,
   p.device_brand protocol,p.assigned_branch_id branch_id,p.local_ip,p.local_port,COALESCE(p.is_active,0) enabled,
   p.last_heartbeat_at,COALESCE(p.revision,0) revision,
   CASE WHEN p.device_id IS NULL THEN 'unconfigured' WHEN p.is_active=0 THEN 'disabled'
    WHEN p.last_heartbeat_at IS NULL THEN 'pending' WHEN p.last_heartbeat_at>=unixepoch()-180 THEN 'online' ELSE 'offline' END connection_status
   FROM hrm_attendance_devices d LEFT JOIN biometric_attendance_devices p ON p.device_id=d.id AND p.tenant_id=?
   WHERE d.vendor<>'Mobile GPS' ORDER BY d.device_name,d.id LIMIT 500`).bind(tenant).all(),
   env.DB.prepare("SELECT id,name FROM branches WHERE status='active' ORDER BY name,id LIMIT 500").all()]);
  return json({success:true,devices:dev.results,branches:branch.results,setup:settings(origin),canManage:auth.canManage});
 }catch{return fail("Device connector settings temporarily unavailable",503);}
}
const bounded=async(request:Request)=>{
 if((request.headers.get("Content-Type")||"").split(";")[0]!=="application/json")return null;
 const reader=request.body?.getReader();if(!reader)return null;const buf=new Uint8Array(4096);let n=0;
 while(true){const a=await reader.read();if(a.done)break;if(n+a.value.length>buf.length){await reader.cancel();return null;}buf.set(a.value,n);n+=a.value.length;}
 try{const v=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,n)));return v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;}
 catch{return null;}
};
function localAddress(a:string){
 const m=a.split(".");if(m.length!==4||m.some(p=>!/^(?:0|[1-9]\d{0,2})$/.test(p)||Number(p)>255))return false;
 const [x,y]=m.map(Number);return x===10||x===192&&y===168||x===172&&y>=16&&y<=31;
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return fail("Invalid request",403);
 try{
  const env=context.cloudflare.env as AuthEnv&ConnectorEnv, auth=await identity(request,env);
  if(auth.error)return auth.error;
  if(!auth.canManage)return fail("Device management and enrollment permissions required",403);
  const body=await bounded(request);
  if(!body||!safeId(body.device_id))return fail("Valid device ID required",400);
  const id=body.device_id, {tenant,origin}=auth.scope, staffId=auth.viewer.staffId;
  const device=await env.DB.prepare(`SELECT d.id,d.serial_number,p.revision,p.is_active
   FROM hrm_attendance_devices d LEFT JOIN biometric_attendance_devices p ON p.device_id=d.id AND p.tenant_id=?
   WHERE d.id=? AND d.vendor<>'Mobile GPS'`).bind(tenant,id).first<{id:number;serial_number:string|null;revision:number|null;is_active:number|null}>();
  if(!device)return fail("Physical device unavailable",404);
  if(body.revision!==undefined&&body.revision!==(device.revision??0))return fail("Connector changed. Refresh and try again.",409);
  const canonical="EXISTS(SELECT 1 FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?)";
  const audit=(name:string)=>env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
   SELECT ?,?,'hrm','attendance_device',?,? WHERE changes()=1`).bind(staffId,name,String(id),JSON.stringify({tenant_id:tenant}));
  const op=body.operation;
  if(op==="set_active"){
   if(!device.revision||typeof body.enabled!=="boolean")return fail("Existing connector and active state required",400);
   const enabled=Number(body.enabled);
   const [r]=await env.DB.batch([env.DB.prepare(`UPDATE biometric_attendance_devices AS p SET is_active=?,revision=revision+1,
    last_heartbeat_at=NULL,updated_by=?,updated_at=unixepoch() WHERE tenant_id=? AND device_id=? AND revision=? AND ${canonical}
    AND (?=0 OR EXISTS(SELECT 1 FROM hrm_device_employee_mappings m JOIN hrm_biometric_staff_ids k
      ON k.tenant_id=p.tenant_id AND k.staff_id=m.staff_id AND k.device_user_id=m.external_employee_id
      JOIN staff s ON s.id=m.staff_id AND s.is_active=1 WHERE m.device_id=p.device_id
      AND (p.assigned_branch_id IS NULL OR EXISTS(SELECT 1 FROM staff_branch_scopes a WHERE a.staff_id=s.id AND a.branch_id=p.assigned_branch_id))))`)
    .bind(enabled,staffId,tenant,id,device.revision,tenant,enabled),audit("hrm.secure_connector.status")]);
   return Number(r.meta.changes)===1?json({success:true,enabled:body.enabled}):fail("Map eligible staff or refresh the connector first",409);
  }
  if(!["configure","rotate"].includes(String(op)))return fail("Unknown operation",400);
  const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join(""),hash=await digestHex(token);
  let write:D1PreparedStatement;
  if(op==="rotate"){
   if(!device.revision)return fail("Register the connector before rotating",409);
   write=env.DB.prepare(`UPDATE biometric_attendance_devices SET device_token_hash=?,revision=revision+1,last_heartbeat_at=NULL,
    updated_by=?,updated_at=unixepoch() WHERE tenant_id=? AND device_id=? AND revision=? AND ${canonical}`)
    .bind(hash,staffId,tenant,id,device.revision,tenant);
  }else{
   const serial=body.serial_number,protocol=body.protocol,branch=body.branch_id??null,ip=body.local_ip??null,port=body.local_port??null;
   if(!serialValid(serial)||typeof protocol!=="string"||!kinds.includes(protocol)||(branch!==null&&!safeId(branch))||
    (ip!==null&&(typeof ip!=="string"||!localAddress(ip)))||(port!==null&&(!safeId(port)||port>65535))||
    (protocol!=="LAN_COLLECTOR_PULL"&&(ip!==null||port!==null)))return fail("Invalid device protocol, serial, branch or LAN settings",400);
   if(device.is_active===1)return fail("Disable the connector before changing setup",409);
   if(device.serial_number&&device.serial_number!==serial)return fail("Serial number must match the registered device",409);
   if(branch!==null&&!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return fail("Select an active branch",400);
   write=env.DB.prepare(`INSERT INTO biometric_attendance_devices(tenant_id,device_id,device_brand,device_serial_number,device_token_hash,
      assigned_branch_id,local_ip,local_port,updated_by)
    SELECT ?,?,?,?,?,?,?,?,? WHERE ${canonical} AND COALESCE((SELECT revision FROM biometric_attendance_devices WHERE tenant_id=? AND device_id=?),0)=?
    ON CONFLICT(tenant_id,device_id) DO UPDATE SET device_brand=excluded.device_brand,device_serial_number=excluded.device_serial_number,
     device_token_hash=excluded.device_token_hash,assigned_branch_id=excluded.assigned_branch_id,local_ip=excluded.local_ip,local_port=excluded.local_port,
     revision=biometric_attendance_devices.revision+1,last_heartbeat_at=NULL,updated_by=excluded.updated_by,updated_at=unixepoch()
    WHERE biometric_attendance_devices.is_active=0`)
    .bind(tenant,id,protocol,serial,hash,branch,ip,port,staffId,tenant,tenant,id,device.revision??0);
  }
  const [saved]=await env.DB.batch([write,audit(op==="rotate"?"hrm.secure_connector.token.rotate":"hrm.secure_connector.configure")]);
  if(Number(saved.meta.changes)!==1)return fail("Device setup changed. Refresh and try again.",409);
  return json({success:true,token,setup:settings(origin,token),message:"Copy the device credential now. It cannot be shown again."});
 }catch(error){return fail(/unique constraint failed/i.test(String(error))?"Serial is already registered in this ISP":"Could not save the secure connector",/unique constraint failed/i.test(String(error))?409:503);}
}
