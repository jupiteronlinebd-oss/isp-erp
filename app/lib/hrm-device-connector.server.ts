import {digestHex} from "./auth.server";
import {readHrmTimeZone} from "./hrm-attendance-reconcile.server";
import {handleHrmDeviceIngest} from "./hrm-device-ingest.server";
import {readGatewayTenant} from "../../workers/lib/gateway-credential-vault";
export type ConnectorEnv={DB:D1Database;ATTENDANCE_CONNECTOR_ORIGIN?:string;ATTENDANCE_CONNECTOR_TENANT_ID?:string};
export const connectorEndpoint="/api/v1/attendance/device-push";
export const serialValid=(v:unknown):v is string=>typeof v==="string"&&/^[a-zA-Z0-9._-]{1,120}$/.test(v);
export const staffMachineId=(v:unknown):v is string=>typeof v==="string"&&/^\d{1,32}$/.test(v);
const responseHeaders={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:responseHeaders});
const plain=(message:string,status=200)=>new Response(message,{status,headers:{...responseHeaders,"Content-Type":"text/plain; charset=utf-8"}});
export async function attendanceConnectorScope(env:ConnectorEnv,request:Request){
 const origin=env.ATTENDANCE_CONNECTOR_ORIGIN, configured=env.ATTENDANCE_CONNECTOR_TENANT_ID;
 if(!configured||!origin)return null;
 try{const parsed=new URL(origin);if(parsed.protocol!=="https:"||parsed.origin!==origin||new URL(request.url).origin!==origin)return null;}catch{return null;}
 const tenant=await readGatewayTenant(env.DB);
 return tenant===configured?{tenant,origin}:null;
}
export type AcceptedPhysicalConnector={tenantId:string;deviceId:number;deviceUid:string;tokenHash:string;revision:number};
type Registered=AcceptedPhysicalConnector&{serial:string;brand:string;lastBeat:number|null};
async function fromToken(db:D1Database,tenantId:string,token:string):Promise<Registered|null>{
 const hash=await digestHex(token.toLowerCase());
 return db.prepare(`SELECT p.tenant_id tenantId,p.device_id deviceId,d.device_uid deviceUid,p.device_serial_number serial,
  p.device_brand brand,p.device_token_hash tokenHash,p.revision,p.last_heartbeat_at lastBeat
  FROM biometric_attendance_devices p JOIN hrm_attendance_devices d ON d.id=p.device_id
  JOIN nms_connection_tenant t ON t.singleton=1 AND t.tenant_id=p.tenant_id
  WHERE p.tenant_id=? AND p.device_token_hash=? AND p.is_active=1 AND d.vendor<>'Mobile GPS'`)
  .bind(tenantId,hash).first<Registered>();
}
const connectorRevision=`EXISTS (SELECT 1 FROM biometric_attendance_devices p JOIN nms_connection_tenant t
 ON t.singleton=1 AND p.tenant_id=t.tenant_id
 WHERE p.tenant_id=? AND p.device_id=? AND p.device_token_hash=? AND p.revision=? AND p.is_active=1)`;
const scopeArgs=(d:Registered)=>[d.tenantId,d.deviceId,d.tokenHash,d.revision] as const;
async function rejection(db:D1Database,tenant:string|null,endpoint:string){
 if(!tenant){console.warn("Attendance connector rejected",{endpoint,scope:"unverified"});return;}
 try{
  const minute=Math.floor(Date.now()/60000);
  await db.batch([
   db.prepare(`INSERT INTO hrm_biometric_connector_rejections(tenant_id,minute,endpoint,rejected_count) VALUES(?,?,?,1)
    ON CONFLICT(tenant_id,minute,endpoint) DO UPDATE SET rejected_count=MIN(rejected_count+1,2147483647)`).bind(tenant,minute,endpoint),
   db.prepare("DELETE FROM hrm_biometric_connector_rejections WHERE tenant_id=? AND minute<?").bind(tenant,minute-10080),
  ]);
 }catch{console.warn("Attendance connector reject counter unavailable",{endpoint});}
}
async function budget(db:D1Database,d:Registered){
 const r=await db.prepare(`INSERT INTO hrm_biometric_connector_rate(tenant_id,device_id,window,used)
  SELECT ?,?,unixepoch()/60,1 WHERE ${connectorRevision}
  ON CONFLICT(tenant_id,device_id) DO UPDATE SET used=CASE WHEN excluded.window>window THEN 1 ELSE MIN(used+1,121) END,
   window=MAX(window,excluded.window) RETURNING used`)
  .bind(d.tenantId,d.deviceId,...scopeArgs(d)).first<{used:number}>();
 return !r?"revoked":r.used>120?"limited":"ok";
}
async function heartbeat(db:D1Database,d:Registered){
 // A push heartbeat proves the authenticated connector reached ERP, not an
 // independent successful probe by an on-premises bridge.
 const r=await db.prepare(`UPDATE biometric_attendance_devices
   SET last_heartbeat_at=CASE WHEN last_heartbeat_at>unixepoch() THEN last_heartbeat_at ELSE unixepoch() END
   WHERE tenant_id=? AND device_id=? AND ${connectorRevision}`).bind(d.tenantId,d.deviceId,...scopeArgs(d)).run();
 return Number(r.meta?.changes)===1;
}
async function cappedText(request:Request,max=8192){
 const reader=request.body?.getReader();
 if(!reader||Number(request.headers.get("Content-Length")||0)>max)return null;
 const bytes=new Uint8Array(max);let n=0;
 while(true){const p=await reader.read();if(p.done)break;
  if(n+p.value.length>max){await reader.cancel();return null;}bytes.set(p.value,n);n+=p.value.length;}
 try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,n));}catch{return null;}
}
const types=["check_in","check_out","break_start","break_end"] as const;
type PunchType=typeof types[number];
type Punch={external_employee_id:string;occurred_at:string;punch_type:PunchType};
function getType(v:unknown):PunchType|null{
 if(typeof v!=="string")return null;
 if(types.includes(v as PunchType))return v as PunchType;
 return v==="0"?"check_in":v==="1"?"check_out":null;
}
function timestamp(value:unknown){
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
 const datePart=value.slice(0,10),day=Date.parse(datePart+"T00:00:00Z");
 const ms=Date.parse(value);
 return Number.isFinite(ms)&&Number.isFinite(day)&&new Date(day).toISOString().slice(0,10)===datePart&&Number(value.slice(11,13))<=23?new Date(ms).toISOString():null;
}
/** Convert terminal local time to a unique instant; reject DST gaps and folds. */
export function admsTimestamp(local:string,timeZone:string){
 const text=local.replace(" ","T");
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(text))return null;
 const iso=timestamp(text+"Z");if(!iso)return null;
 try{
  const formatter=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const formatted=(v:number)=>{
   const a=Object.fromEntries(formatter.formatToParts(v).map(x=>[x.type,x.value]));
   return a.year+"-"+a.month+"-"+a.day+"T"+a.hour+":"+a.minute+":"+a.second;
  };
  const wall=Date.parse(iso),out=new Set<number>();
  for(const hours of [-24,-6,0,6,24]){
   const sample=wall+hours*3600000,shift=Date.parse(formatted(sample)+"Z")-sample,actual=wall-shift;
   if(formatted(actual)===text)out.add(actual);
  }
  return out.size===1?new Date(out.values().next().value!).toISOString():null;
 }catch{return null;}
}
export function parseAdmsAttendance(raw:string,zone:string):Punch[]|null{
 const lines=raw.split(/\r?\n/).filter(x=>x.length);
 if(!lines.length||lines.length>25)return null;
 const result:Punch[]=[];
 for(const line of lines){
  const [id,time,state]=line.split("\t");
  const type=getType(state),occurred=admsTimestamp(time??"",zone);
  if(!staffMachineId(id)||!type||!occurred)return null;
  result.push({external_employee_id:id,punch_type:type,occurred_at:occurred});
 }
 return result;
}
async function deliver(env:ConnectorEnv,request:Request,device:Registered,punches:Punch[]){
 const now=Date.now();
 if(punches.some(p=>Date.parse(p.occurred_at)>now+120000||Date.parse(p.occurred_at)<now-31*86400000))
  return {status:422,body:{success:false,error:"Timestamp outside the accepted window."}};
 // Stable receipt across collectors, webhook and ADMS retries.
 const output=[];
 for(const p of punches){
  const key=await digestHex(JSON.stringify([device.deviceId,p.external_employee_id,p.punch_type,p.occurred_at]));
  const internal=new Request(new URL("/api/hrm/device-ingest",request.url),{method:"POST",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({...p,external_event_id:"physical:"+key})});
  const result=await handleHrmDeviceIngest(internal,env,device);
  if(!result.ok)return {status:result.status,body:{success:false,accepted:output.length,error:"One punch could not be accepted. Correct the source or mapping and retry."}};
  output.push({duplicate:(await result.json() as {duplicate?:boolean}).duplicate===true});
 }
 return {status:200,body:{success:true,accepted:output.length,duplicates:output.filter(x=>x.duplicate).length}};
}
export async function serveAttendanceConnector(request:Request,env:ConnectorEnv){
 const url=new URL(request.url),path=url.pathname,adms=path.startsWith("/iclock/"),label=adms?"adms":"webhook";
 let tenant:string|null=null;
 const failAuth=async()=>{await rejection(env.DB,tenant,label);return adms?plain("Unauthorized",401):json({success:false,error:"Unauthorized"},401);};
 try{
  const scope=await attendanceConnectorScope(env,request);tenant=scope?.tenant??null;
  if(!tenant)return await failAuth();
  let token:string|null=null;
  const bearer=/^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get("Authorization")||"")?.[1];
  const header=request.headers.get("X-Device-Token"),pathToken=adms?/^\/iclock\/(?:cdata|getrequest)\/([a-f0-9]{64})$/i.exec(path)?.[1]:null;
  if(adms){
   if(pathToken){
    if((header&&header.toLowerCase()!==pathToken.toLowerCase())||(bearer&&bearer.toLowerCase()!==pathToken.toLowerCase()))return await failAuth();
    token=pathToken;
   }
  }else token=header;
  if(!token||!/^[a-f0-9]{64}$/i.test(token))return await failAuth();
  const device=await fromToken(env.DB,tenant,token);
  if(!device)return await failAuth();
  if(adms){
   const sn=url.searchParams.getAll("SN");
   if(device.brand!=="ZKTECO_ADMS"||sn.length!==1||!serialValid(sn[0])||sn[0]!==device.serial)return await failAuth();
   const gate=await budget(env.DB,device);
   if(gate==="revoked")return await failAuth();
   if(gate==="limited")return plain("Rate limited",429);
   const poll=/\/getrequest(?:\/|$)/.test(path);
   if((poll&&request.method!=="GET")||(!poll&&!["GET","POST"].includes(request.method)))return plain("Method not allowed",405);
   if(!(await heartbeat(env.DB,device)))return await failAuth();
   if(request.method==="GET")return plain("OK");
   if(url.searchParams.get("table")!=="ATTLOG")return plain("Unsupported table",422);
   const raw=await cappedText(request);
   const punches=raw===null?null:parseAdmsAttendance(raw,await readHrmTimeZone(env.DB));
   if(!punches)return plain("Invalid or unsupported attendance rows",422);
   const r=await deliver(env,request,device,punches);
   if(r.status===401)return await failAuth();
   return r.status===200?plain("OK: "+punches.length):plain("Attendance could not be accepted",r.status);
  }
  if(request.method!=="POST")return json({success:false,error:"POST required"},405);
  const gate=await budget(env.DB,device);
  if(gate==="revoked")return await failAuth();
  if(gate==="limited")return json({success:false,error:"Rate limited"},429);
  if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")
    return json({success:false,error:"JSON required"},415);
  const raw=await cappedText(request);let input:any;
  try{if(raw===null)throw Error();input=JSON.parse(raw);}catch{return json({success:false,error:"Invalid or oversized JSON"},400);}
  const arr=Array.isArray(input)?input:Array.isArray(input?.punches)?input.punches:[input];
  if(!arr.length||arr.length>25)return json({success:false,error:"Use 1–25 punches"},400);
  const serials=arr.map(p=>p?.device_sn??input?.device_sn);
  if((input?.device_sn!==undefined&&input.device_sn!==device.serial)||serials.some(s=>!serialValid(s)||s!==device.serial))return await failAuth();
  if(!(await heartbeat(env.DB,device)))return await failAuth();
  if(!Array.isArray(input)&&input.event_type==="heartbeat"&&!input.punches)return json({success:true,status:"received"});
  const punches:Punch[]=[];
  for(const row of arr){
   const id=row?.device_user_id,kind=getType(row?.punch_type??row?.punch_state),at=timestamp(row?.punched_at);
   if(!staffMachineId(id)||!kind||!at)return json({success:false,error:"Machine ID, explicit IN/OUT and ISO timestamp required"},422);
   punches.push({external_employee_id:id,punch_type:kind,occurred_at:at});
  }
  const result=await deliver(env,request,device,punches);
  if(result.status===401)return await failAuth();
  return json(result.body,result.status);
 }catch{return adms?plain("Temporarily unavailable",503):json({success:false,error:"Connector temporarily unavailable"},503);}
}
