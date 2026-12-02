// Compatibility for owner-frozen v7 payloads, not a new device transport.
import {hasPermission,type StaffSession} from "../../app/lib/auth.server";
import {paymentPortalTenant,type PaymentPolicyEnv} from "../../app/lib/payment-tenant-policy.server";
import {bindV7RouterIdentity,parseV7IdentityEvidence} from "../../app/lib/mikrotik-v7-identity.server";
import {authenticateMikrotikAgentRequest,hashMikrotikToken,handleMikrotikAgentAck} from "./mikrotik-agent";
import {writeVerifiedBackupChunk} from "./backup-crypto";
import {collectionAllowedSql,collectionPermitted} from "../../app/lib/collector-policy.server";
import {automaticBackupGuard,scheduleExecutionSql} from "../../app/lib/network-backup-schedule-policy.server";
export type FrozenIngestEnv=PaymentPolicyEnv & {ERP_FROZEN_V7_INGEST_MODE?:string;ERP_FROZEN_V7_INGEST_ORIGIN?:string;BACKUPS?:R2Bucket;BACKUP_ENCRYPTION_KEY?:string;PPPOE_ENCRYPTION_KEY?:string};
const headers={"Cache-Control":"no-store"};
const reply=(body:object,status=200)=>Response.json(body,{status,headers});
const deny=()=>reply({success:false,error:"Frozen v7 enrollment unavailable."},403);
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const eventId=async(fields:unknown[])=>"v7-"+hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(fields)))));
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validId=(n:number)=>Number.isSafeInteger(n)&&n>0;
export function frozenIngressEnabled(env:FrozenIngestEnv,request:Request){
 if(env.ERP_FROZEN_V7_INGEST_MODE!=="opt-in-v1"||!env.ERP_FROZEN_V7_INGEST_ORIGIN)return false;
 try{return new URL(request.url).protocol==="https:"&&new URL(request.url).origin===env.ERP_FROZEN_V7_INGEST_ORIGIN;}catch{return false;}
}
// Frozen RouterOS sends wall-clock date/time without an offset. Resolve using
// the enrolled router's explicit timezone, never the server or browser zone.
// Ambiguous or nonexistent DST times are rejected, not silently adjusted.
export function frozenClockUtc(value:unknown,timezone:string):string|null{
 if(typeof value!=="string"||value.length>35||typeof timezone!=="string"||!timezone)return null;
 let raw=value;
 const old=/^([a-z]{3})\/(\d{2})\/(\d{4})T(\d{2}:\d{2}:\d{2})$/i.exec(raw);
 if(old){
  const month=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(old[1].toLowerCase())+1;
  if(!month)return null;
  raw=old[3]+"-"+String(month).padStart(2,"0")+"-"+old[2]+"T"+old[4];
 }
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw))return null;
 const wall=Date.parse(raw+"Z");
 if(!Number.isFinite(wall)||new Date(wall).toISOString().slice(0,19)!==raw)return null;
 try{
  const fmt=new Intl.DateTimeFormat("en-GB",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const local=(ms:number)=>{
   const p=Object.fromEntries(fmt.formatToParts(new Date(ms)).map(part=>[part.type,part.value]));
   return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second;
  };
  const offsets=new Set<number>();
  for(let i=-36;i<=36;i+=6){
   const probe=wall+i*3600000;
   offsets.add(Date.parse(local(probe)+"Z")-probe);
  }
  const candidates=[...offsets].map(o=>wall-o).filter(t=>Number.isFinite(t)&&local(t)===raw);
  return candidates.length===1?new Date(candidates[0]).toISOString():null;
 }catch{return null;}
}
type Enrollment={tenantId:string;routerId:number;telemetryId:number;credentialHash:string;mode:"agent"|"hybrid";expected_serial_kind:"routerboard"|"software-id";router_clock_timezone:string;serial_value:string|null;serial_kind:string|null;bound_at_ms:number|null};
async function enrollment(env:FrozenIngestEnv,request:Request,telemetryId:number):Promise<Enrollment|null>{
 if(!frozenIngressEnabled(env,request)||!validId(telemetryId))return null;
 const tenantId=paymentPortalTenant(env),token=/^Bearer (josmt_[0-9a-f]{64})$/.exec(request.headers.get("Authorization")||"");
 if(!tenantId||!token)return null;
 try{
  const identity=await authenticateMikrotikAgentRequest(request,env);
  if(!identity)return null;
  const credentialHash=await hashMikrotikToken(token[1]);
  const row=await env.DB.prepare("SELECT l.mode,l.expected_serial_kind,l.router_clock_timezone,l.serial_value,l.serial_kind,l.bound_at_ms FROM mikrotik_v7_identity_locks l JOIN network_ingest_routers n ON n.mikrotik_router_id=l.router_id AND n.is_active=1 JOIN erp_mikrotik_routers r ON r.id=l.router_id AND r.is_active=1 JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1 WHERE l.tenant_id=? AND l.router_id=? AND n.id=? AND t.token_hash=? AND (r.connection_mode='router_agent' OR (l.mode='hybrid' AND EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1)))").bind(tenantId,identity.routerId,telemetryId,credentialHash).first<Pick<Enrollment,"mode"|"expected_serial_kind"|"router_clock_timezone"|"serial_value"|"serial_kind"|"bound_at_ms">>();
  if(!row||!["routerboard","software-id"].includes(row.expected_serial_kind)||!row.router_clock_timezone||row.serial_kind&&row.serial_kind!==row.expected_serial_kind)return null;
  return {...row,tenantId,routerId:identity.routerId,telemetryId,credentialHash};
 }catch{return null;}
}
const serialMatches=(e:Enrollment,serial:unknown)=>typeof serial==="string"&&!!e.bound_at_ms&&e.serial_kind===e.expected_serial_kind&&e.serial_value===serial.toUpperCase();
// Explicitly fenced serial check for storage updates after authentication.
const fence="EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t JOIN erp_mikrotik_routers r ON r.id=t.router_id AND r.is_active=1 WHERE t.router_id=? AND t.is_active=1 AND t.token_hash=? AND (r.connection_mode='router_agent' OR (?='hybrid' AND EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1))))";
async function rateLimit(env:FrozenIngestEnv,telemetryId:number){
 const r=await env.DB.prepare("INSERT INTO network_ingest_rate_limits (router_id,window_started_at,request_count) VALUES (?,unixepoch(),1) ON CONFLICT(router_id) DO UPDATE SET request_count=CASE WHEN window_started_at<=unixepoch()-60 THEN 1 ELSE request_count+1 END,window_started_at=CASE WHEN window_started_at<=unixepoch()-60 THEN unixepoch() ELSE window_started_at END RETURNING request_count").bind(telemetryId).first<{request_count:number}>();
 return !!r&&r.request_count<=180;
}
async function readBytes(request:Request,max:number){
 if(!request.body||Number(request.headers.get("Content-Length")||0)>max)return null;
 const reader=request.body.getReader(),parts:Uint8Array[]=[];let size=0;
 try{while(true){const item=await reader.read();if(item.done)break;size+=item.value.byteLength;if(size>max){await reader.cancel();return null;}parts.push(item.value);}}
 catch{return null;}finally{reader.releaseLock();}
 if(!size)return null;
 const result=new Uint8Array(size);let at=0;for(const part of parts){result.set(part,at);at+=part.length;}return result;
}
// Only scheduled jobs re-evaluate the current workspace/export capability.
// Keep existing manual requests and already-receiving uploads independent.
async function automaticFrozenExportAllowed(env:FrozenIngestEnv,e:Enrollment,requestId:string,automaticGuard:string){
 if(automaticGuard==="1")return true;
 const origin=await env.DB.prepare(`SELECT s.role FROM network_config_backup_schedule_runs r
  LEFT JOIN network_config_backup_schedules schedule ON schedule.tenant_id=r.tenant_id AND schedule.family=r.family AND schedule.device_id=r.device_id
  LEFT JOIN staff s ON s.id=schedule.requested_by WHERE r.id=?`).bind(requestId).first<{role:string|null}>();
 if(!origin)return true;
 if(!origin.role||!["admin","super_admin"].includes(origin.role))return false;
 const {featureEnabled}=await import("../../app/lib/enterprise-controls.server");
 if(!(await Promise.all([featureEnabled(env,"network_config_backup"),featureEnabled(env,"network_device_workspace"),featureEnabled(env,"mikrotik_workspace")])).every(Boolean))return false;
 const {deviceOverrides}=await import("../../app/lib/device-visibility.server");
 const disabled=await deviceOverrides(env.DB,e.tenantId,origin.role);
 return !disabled.includes("action.export")&&!disabled.includes("family.mikrotik");
}
export async function normalizeFrozenHeartbeat(env:FrozenIngestEnv,request:Request,telemetryId:number,body:unknown){
 if(!record(body)||!exact(body,["event_type","serial","timestamp","identity","board_name","version","uptime","cpu_load","free_memory","total_memory"])||body.event_type!=="heartbeat")return null;
 const e=await enrollment(env,request,telemetryId);
 if(!e)return null;
 const timestamp=frozenClockUtc(body.timestamp,e.router_clock_timezone),ev=parseV7IdentityEvidence({serial_kind:e.expected_serial_kind,serial:body.serial,identity:body.identity,board_name:body.board_name,routeros_version:body.version});
 const cpu=body.cpu_load,free=body.free_memory,total=body.total_memory,uptime=body.uptime;
 if(!timestamp||Math.abs(Date.now()-Date.parse(timestamp))>300000||!ev||
    !/^[A-Za-z0-9 _.,:@()+_\/-]{1,64}$/.test(ev.identity)||! /^[A-Za-z0-9 _.,:@()+_\/-]{1,80}$/.test(ev.board_name)||
    typeof uptime!=="string"||!/^[A-Za-z0-9 dhmsw:,.+-]{1,80}$/.test(uptime)||
    typeof cpu!=="number"||!Number.isFinite(cpu)||cpu<0||cpu>100||typeof free!=="number"||!Number.isSafeInteger(free)||free<0||typeof total!=="number"||!Number.isSafeInteger(total)||total<free)return null;
 const bound=await bindV7RouterIdentity(env,e,ev);
 if(!bound.bound)return null;
 return {event_type:"router_snapshot",event_id:await eventId([e.tenantId,e.routerId,"heartbeat",timestamp,ev.serial,ev.identity,ev.board_name,ev.routeros_version,uptime,cpu,free,total]),timestamp,identity:ev.identity,board_name:ev.board_name,routeros_version:ev.routeros_version,uptime,cpu_load:cpu,free_memory:free,total_memory:total};
}
export async function handleFrozenPppoeIngress(request:Request,env:FrozenIngestEnv,telemetryId:number,kind:"sync"|"ack"|"backup"){
 if(!frozenIngressEnabled(env,request))return reply({success:false},404);
 if(request.method!=="POST")return reply({success:false},405);
 const e=await enrollment(env,request,telemetryId);
 if(!e)return deny();
 try{
  if(!await rateLimit(env,telemetryId))return reply({success:false,error:"Rate limit exceeded."},429);
  const serial=request.headers.get("X-Router-Serial");
  if(kind==="backup"){
   if(!serialMatches(e,serial)||!env.BACKUPS||!env.BACKUP_ENCRYPTION_KEY||!/^[0-9a-f]{64}$/i.test(env.BACKUP_ENCRYPTION_KEY))return deny();
   const type=(request.headers.get("Content-Type")||"application/octet-stream").split(";")[0].trim().toLowerCase();
   if(!["application/octet-stream","text/plain"].includes(type))return reply({success:false,error:"A raw export body is required."},415);
   // Only one pending, unexpired owner-authorized request. Never accept
   // unsolicited exports or a repeat after an ambiguous storage outcome.
   const automatic=await automaticBackupGuard(env.DB,"mikrotik","q.request_id","q.tenant_id","q.router_id");
   const now=Date.now(),job=await env.DB.prepare("SELECT request_id FROM mikrotik_v7_export_requests q WHERE tenant_id=? AND router_id=? AND status='pending' AND expires_at_ms>? AND ("+automatic+")").bind(e.tenantId,e.routerId,now).first<{request_id:string}>();
   if(!job||!await automaticFrozenExportAllowed(env,e,job.request_id,automatic))return reply({success:false,error:"No authorized export request."},409);
   const bytes=await readBytes(request,4*1024*1024);
   if(!bytes)return reply({success:false,error:"Invalid or oversized export."},413);
   try{const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);if(!text.trim()||text.includes("\0")||!/(?:^|\n)\/[a-z]/i.test(text))return reply({success:false,error:"Router text export required."},400);}catch{return reply({success:false,error:"Router text export required."},400);}
   if(!await automaticFrozenExportAllowed(env,e,job.request_id,automatic))return reply({success:false,error:"Export capability changed."},409);
   const claimed=await env.DB.prepare("UPDATE mikrotik_v7_export_requests AS q SET status='receiving' WHERE tenant_id=? AND router_id=? AND request_id=? AND status='pending' AND expires_at_ms>? AND "+fence+" AND ("+automatic+")").bind(e.tenantId,e.routerId,job.request_id,Date.now(),e.routerId,e.credentialHash,e.mode).run();
   if(Number(claimed.meta.changes)!==1)return reply({success:false,error:"Export request changed."},409);
   try{
    const runId=job.request_id,key="backups/"+runId+"/routers/"+e.tenantId+"/"+e.routerId+"/export.rsc.enc";
    const receipt=await writeVerifiedBackupChunk(env.BACKUPS,env.BACKUP_ENCRYPTION_KEY,runId,key,bytes);
    const stored=await env.DB.prepare("UPDATE mikrotik_v7_export_requests SET status='stored',receipt_json=?,completed_at_ms=? WHERE tenant_id=? AND router_id=? AND request_id=? AND status='receiving'").bind(JSON.stringify(receipt),Date.now(),e.tenantId,e.routerId,runId).run();
    if(Number(stored.meta.changes)!==1)throw Error("Receipt not persisted");
    return reply({success:true,stored:true,request_id:runId});
   }catch{
    await env.DB.prepare("UPDATE mikrotik_v7_export_requests SET status='uncertain' WHERE tenant_id=? AND router_id=? AND request_id=? AND status='receiving'").bind(e.tenantId,e.routerId,job.request_id).run().catch(()=>{});
    return reply({success:false,error:"Export outcome requires recovery review."},503);
   }
  }
  if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return reply({success:false},415);
  const bytes=await readBytes(request,8192);
  if(!bytes)return reply({success:false},413);
  let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return reply({success:false},400);}
  if(!record(body))return reply({success:false},400);
  if(kind==="ack"){
   // Counts are NEVER an acknowledgement. Forward only genuine bounded,
   // typed results to the canonical command ACK implementation.
   if(!serialMatches(e,serial)||!exact(body,["results"])||!Array.isArray(body.results)||body.results.length<1||body.results.length>50)return deny();
   const seen=new Set<number>();
   for(const result of body.results){
    if(!record(result)||!validId(Number(result.id))||typeof result.id!=="number"||typeof result.success!=="boolean"||
      typeof result.username!=="string"||!result.username.trim()||result.username.length>128||
      typeof result.enabled!=="boolean"||typeof result.online!=="boolean"||
      !Number.isSafeInteger(result.control_version)||Number(result.control_version)<=0||seen.has(Number(result.id)))return reply({success:false,error:"Typed command result required."},400);
    seen.add(Number(result.id));
    // Do not broaden the canonical ACK authority. Require the current
    // claimed command, its assigned router, username and control revision.
    const claimed=await env.DB.prepare("SELECT ctrl.desired_state FROM mikrotik_agent_commands cmd JOIN customers c ON c.id=cmd.customer_id LEFT JOIN packages p ON p.id=c.package_id JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id WHERE cmd.id=? AND cmd.router_id=? AND cmd.status='claimed' AND COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=cmd.router_id AND c.username=? AND ctrl.requested_pppoe_username=? AND ctrl.version=? AND datetime(ctrl.requested_at)<=datetime(cmd.claimed_at) AND ctrl.sync_state IN ('pending','failed')").bind(result.id,e.routerId,result.username,result.username,result.control_version).first<{desired_state:string}>();
    if(!claimed||result.success&&(claimed.desired_state!==(result.enabled?"on":"off")||!result.enabled&&result.online))return reply({success:false,error:"Current claimed command evidence required."},409);
   }
   return handleMikrotikAgentAck(new Request(request.url,{method:"POST",headers:{"Authorization":request.headers.get("Authorization")||"","Content-Type":"application/json"},body:JSON.stringify(body)}),env);
  }
  if(!exact(body,["event_type","identity","serial","timestamp","active","total"])||body.event_type!=="pppoe_sync"||!serialMatches(e,body.serial))return deny();
  const timestamp=frozenClockUtc(body.timestamp,e.router_clock_timezone),active=body.active,total=body.total;
  if(!timestamp||Math.abs(Date.now()-Date.parse(timestamp))>300000||typeof body.identity!=="string"||!body.identity.trim()||body.identity.length>64||
    typeof active!=="number"||!Number.isSafeInteger(active)||active<0||typeof total!=="number"||!Number.isSafeInteger(total)||total<0)return reply({success:false},400);
  const id=await eventId([e.tenantId,e.routerId,"pppoe_sync",timestamp,e.serial_value,body.identity,active,total]);
  const permitted=await collectionPermitted(env.DB,[["inventory",e.routerId]]);
  const updated=permitted?await env.DB.prepare("UPDATE mikrotik_v7_identity_locks SET pppoe_event_id=?,pppoe_observed_at=?,pppoe_active_count=?,pppoe_total_count=? WHERE tenant_id=? AND router_id=? AND serial_value=? AND (pppoe_observed_at IS NULL OR pppoe_observed_at<?) AND "+fence+" AND ("+collectionAllowedSql("inventory","mikrotik_v7_identity_locks.router_id")+")").bind(id,timestamp,active,total,e.tenantId,e.routerId,e.serial_value,timestamp,e.routerId,e.credentialHash,e.mode).run():{meta:{changes:0}};
  const accepted=Number(updated.meta.changes)===1;
  const paused=!permitted||(!accepted&&!await collectionPermitted(env.DB,[["inventory",e.routerId]]));
  // A collection pause does not revoke an existing owner-authorized export.
  // The export queue still fences expiry, serial, upload and unknown outcomes.
  let job:{request_id:string}|null=null;
  if((accepted||paused)&&env.BACKUPS&&env.BACKUP_ENCRYPTION_KEY&&/^[0-9a-f]{64}$/i.test(env.BACKUP_ENCRYPTION_KEY)){
   const automatic=await automaticBackupGuard(env.DB,"mikrotik","q.request_id","q.tenant_id","q.router_id");
   job=await env.DB.prepare("SELECT request_id FROM mikrotik_v7_export_requests q WHERE tenant_id=? AND router_id=? AND status='pending' AND expires_at_ms>? AND ("+automatic+")").bind(e.tenantId,e.routerId,Date.now()).first<{request_id:string}>();
   if(job&&!await automaticFrozenExportAllowed(env,e,job.request_id,automatic))job=null;
  }
  return reply({success:true,accepted,...(paused?{paused:true}:{}),event_id:id,backup_now:!!job,commands:[],command_acknowledged:false});
 }catch{return reply({success:false,error:"Frozen v7 compatibility unavailable."},503);}
}

/** Explicit one-shot owner request via the existing backup settings action.
 * No schedules, automatic enrollment, arbitrary files or production enabling. */
export async function requestFrozenRouterExport(env:FrozenIngestEnv,request:Request,actor:StaffSession,input:unknown){
 return frozenRouterExport(env,request,actor,input);
}
// Scheduled exports share the existing queue and verified R2 upload contract.
// This server-only entry point cannot accept a client-supplied request ID through
// the unchanged public HTTP action. Unknown/receiving outcomes are never revived.
export async function enqueueScheduledFrozenRouterExport(env:FrozenIngestEnv,request:Request,actor:StaffSession,routerId:number,requestId:string,authorizedMs:number){
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId))return reply({success:false,error:"Invalid scheduled request identifier."},400);
 const {automationActor}=await import("../../app/lib/collector-automation-auth.server");
 const current=await automationActor(env.DB,actor.staffId,authorizedMs);
 if(!current||!["admin","super_admin"].includes(current.role))return deny();
 const {deviceContext}=await import("../../app/lib/device-workspace.server");
 const scope=await deviceContext(env as import("../../app/lib/auth.server").AuthEnv,current);
 const router=await env.DB.prepare("SELECT branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<{branch_id:number|null;pop_id:number|null}>();
 if(!scope.access.head||scope.tenant!==paymentPortalTenant(env)||scope.disabled.includes("action.export")||!router||!scope.grant("mikrotik","view",router)||!scope.grant("mikrotik","edit",router))return deny();
 return frozenRouterExport(env,request,current,{intent:"request-router-export",router_id:routerId,confirm:true},requestId);
}
async function frozenRouterExport(env:FrozenIngestEnv,request:Request,actor:StaffSession,input:unknown,scheduledRequestId?:string){
 if(!frozenIngressEnabled(env,request)||!["admin","super_admin"].includes(actor.role)||
    !hasPermission(actor,"backup.manage")||!hasPermission(actor,"network.mikrotik.manage")||
    !env.BACKUPS||!env.BACKUP_ENCRYPTION_KEY||!/^[0-9a-f]{64}$/i.test(env.BACKUP_ENCRYPTION_KEY))return deny();
 if(!record(input)||!exact(input,["intent","router_id","confirm"])||input.intent!=="request-router-export"||input.confirm!==true||typeof input.router_id!=="number"||!validId(input.router_id))return reply({success:false,error:"Explicit router export authorization required."},400);
 const tenant=paymentPortalTenant(env);
 if(!tenant)return deny();
 const routerId=input.router_id,requestId=scheduledRequestId??crypto.randomUUID(),now=Date.now();
 try{
  const enrolled=await env.DB.prepare("SELECT 1 AS ok FROM mikrotik_v7_identity_locks l JOIN erp_mikrotik_routers r ON r.id=l.router_id AND r.is_active=1 JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1 WHERE l.tenant_id=? AND l.router_id=? AND l.bound_at_ms IS NOT NULL AND l.serial_kind=l.expected_serial_kind AND (r.connection_mode='router_agent' OR (l.mode='hybrid' AND EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1)))").bind(tenant,routerId).first<{ok:number}>();
  if(!enrolled)return deny();
  if(scheduledRequestId){
   if(!await env.DB.prepare("SELECT 1 WHERE "+scheduleExecutionSql("mikrotik","?","?","?")).bind(requestId,tenant,routerId).first())return reply({success:false,error:"Scheduled export is paused or its authorization changed."},409);
   const existing=await env.DB.prepare("SELECT tenant_id,router_id,requested_by,status,expires_at_ms FROM mikrotik_v7_export_requests WHERE request_id=?").bind(requestId).first<{tenant_id:string;router_id:number;requested_by:number;status:string;expires_at_ms:number}>();
   if(existing){
    if(existing.tenant_id!==tenant||existing.router_id!==routerId||existing.requested_by!==actor.staffId||!["pending","stored"].includes(existing.status))return reply({success:false,error:"Scheduled export requires review; it will not be replayed."},409);
    return reply({success:true,request_id:requestId,expires_at_ms:existing.expires_at_ms},201);
   }
  }
  const result=await env.DB.batch([
   env.DB.prepare("UPDATE mikrotik_v7_export_requests SET status='cancelled',completed_at_ms=? WHERE tenant_id=? AND router_id=? AND status='pending' AND expires_at_ms<=?").bind(now,tenant,routerId,now),
   env.DB.prepare("INSERT INTO mikrotik_v7_export_requests(tenant_id,router_id,request_id,requested_by,requested_at_ms,expires_at_ms) SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM mikrotik_v7_export_requests WHERE tenant_id=? AND router_id=? AND status IN ('pending','receiving','uncertain'))"+(scheduledRequestId?" AND "+scheduleExecutionSql("mikrotik","?","?","?"):"")).bind(tenant,routerId,requestId,actor.staffId,now,now+300000,tenant,routerId,...(scheduledRequestId?[requestId,tenant,routerId]:[])),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.export.request','backup','mikrotik_router',?,? WHERE EXISTS(SELECT 1 FROM mikrotik_v7_export_requests WHERE tenant_id=? AND router_id=? AND request_id=? AND status='pending')").bind(actor.staffId,String(routerId),JSON.stringify({request_id:requestId,expires_at_ms:now+300000}),tenant,routerId,requestId)
  ]);
  if(result.length!==3||!result.every(r=>r.success)||Number(result[1].meta.changes)!==1||Number(result[2].meta.changes)!==1)return reply({success:false,error:"Another export is pending or needs recovery review."},409);
  return reply({success:true,request_id:requestId,expires_at_ms:now+300000},201);
 }catch{return reply({success:false,error:"Router export authorization unavailable."},503);}
}
