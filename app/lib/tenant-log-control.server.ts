import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "./auth.server";
import {encryptMerchant} from "./payment-merchant-vault.server";
import {defaultArchiveDays,defaultDiskThreshold,effectiveArchivePolicy,retentionChoices,type ArchivePolicy,type ArchiveMode} from "./local-archive-policy";
type Env=AuthEnv & {LOG_PAIRING_ROOT_KEY?:string};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers});
const fail=(status:number,message:string):never=>{throw reply({success:false,error:message},status)};
const defaults={log_module_enabled:1,local_btrc_disk_log_enabled:0,max_local_log_gb:10,retention_days:defaultArchiveDays,auto_purge_enabled:1,alert_on_server_offline:1};
// Legacy evidence tables have no tenant column. Only verified isolated owner DB
// is admitted until the central-managed evidence ownership contract is verified.
function tenant(env:Env):string{
 if(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB)return "owner_standalone";
 return fail(403,"Verified isolated installation required");
}
const int=(v:unknown,min:number,max:number):number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:fail(400,"Invalid numeric field");
const flag=(v:unknown)=>int(v,0,1);
const str=(v:unknown,max:number):string=>typeof v==="string"&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f]/.test(v)?v.trim():fail(400,"Invalid text field");
const ip=(v:unknown):string=>{
 const s=str(v,45);
 if(!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)||s.split(".").some(n=>Number(n)>255||String(Number(n))!==n))return fail(400,"Valid IPv4 required");
 return s;
};
const optionalIp=(v:unknown)=>v==null||v===""?null:ip(v);
const choice=(v:unknown,options:string[])=>typeof v==="string"&&options.includes(v)?v:fail(400,"Invalid selection");
const digest=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),n=>n.toString(16).padStart(2,"0")).join("");
const serverFields="id,server_name,os_type,connection_mode,detected_lan_ip,detected_public_ip,listen_bind_ip,syslog_port,query_api_port,priority_role,max_storage_gb,retention_days,status,last_heartbeat_at,config_version,applied_config_version,offline_alert_pending";
type ModeRow={scope_key:string;retention_mode:ArchiveMode;disk_threshold_percent:number};
async function policies(db:D1Database,tenant:string){
 try{
   const {results}=await db.prepare("SELECT scope_key,retention_mode,disk_threshold_percent FROM btrc_local_archive_policy WHERE tenant_id=?").bind(tenant).all<ModeRow>();
   return new Map(results.map(row=>[row.scope_key,{retention_mode:row.retention_mode,disk_threshold_percent:row.disk_threshold_percent}]));
 }catch(error){if(/no such table: (?:main\.)?btrc_local_archive_policy/i.test(String(error)))return new Map<string,Omit<ModeRow,"scope_key">>();throw error}
}
function policyWrite(db:D1Database,tenant:string,key:string,v:Record<string,unknown>,days:number,guard=false){
 const mode=choice(v.retention_mode,key==="tenant"?["legacy","preset","custom","lifetime"]:["legacy","preset","custom","lifetime","inherit"]);
 if(mode==="preset"&&!retentionChoices.some(p=>p.days===days))return fail(400,"Unknown retention preset");
 const threshold=int(v.disk_threshold_percent,50,95);
 return db.prepare("INSERT INTO btrc_local_archive_policy(tenant_id,scope_key,retention_mode,disk_threshold_percent) SELECT ?,?,?,? WHERE "+(guard?"changes()=1":"1")+" ON CONFLICT(tenant_id,scope_key) DO UPDATE SET retention_mode=excluded.retention_mode,disk_threshold_percent=excluded.disk_threshold_percent").bind(tenant,key,mode,threshold);
}
async function settings(db:D1Database,t:string){
 const row=await db.prepare("SELECT log_module_enabled,local_btrc_disk_log_enabled,max_local_log_gb,retention_days,auto_purge_enabled,alert_on_server_offline FROM tenant_log_settings WHERE tenant_id=?").bind(t).first<typeof defaults>();
 return {...(row??defaults),retention_mode:row?"legacy" as const:"preset" as const,disk_threshold_percent:defaultDiskThreshold};
}
async function health(db:D1Database,t:string){
 // A persisted transition queues an alert, never claims it was delivered.
 // No arbitrary gateway calls/remote requests from an untrusted host address.
 await db.prepare("UPDATE tenant_log_servers SET status='offline',offline_alert_pending=CASE WHEN EXISTS(SELECT 1 FROM tenant_log_settings s WHERE s.tenant_id=? AND s.alert_on_server_offline=1) THEN 1 ELSE offline_alert_pending END WHERE tenant_id=? AND status IN ('online','degraded') AND last_heartbeat_at<datetime('now','-5 minutes')").bind(t,t).run();
 const rows=(await db.prepare("SELECT "+serverFields+" FROM tenant_log_servers WHERE tenant_id=? ORDER BY priority_role DESC,id").bind(t).all()).results||[];
 const active=rows.find(r=>r.status==="online"&&r.priority_role==="primary")??rows.find(r=>r.status==="online"&&r.priority_role==="backup")??null;
 return {servers:rows,selected_server_id:active?.id??null,selection_only:true};
}
async function admin(env:Env,request:Request){
 const s=await getStaffSession(env,request,false,{throwOnError:true});
 if(!s)return fail(401,"Authentication required");
 if(s.role!=="admin"&&s.role!=="super_admin")return fail(403,"Administrator required");
 return s;
}
async function audit(db:D1Database,staffId:number,t:string,action:string,entity:string){
 await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'btrc','log_configuration',?,?)").bind(staffId,action,entity,JSON.stringify({tenant_id:t})).run();
}
async function body(request:Request):Promise<Record<string,unknown>>{
 if(!request.headers.get("content-type")?.toLowerCase().includes("application/json"))return fail(415,"JSON required");
 const reader=request.body?.getReader();if(!reader)return fail(400,"Body required");
 const decoder=new TextDecoder("utf-8",{fatal:true});let size=0,raw="";
 try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>8192){await reader.cancel();return fail(413,"Payload too large");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();const v:unknown=JSON.parse(raw);if(!v||typeof v!=="object"||Array.isArray(v))return fail(400,"JSON object required");return v as Record<string,unknown>;}catch(e){if(e instanceof Response)throw e;return fail(400,"Invalid JSON");}
}
function utc(v:string|null):string{
 if(!v||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().replace(".000Z","Z")!==v)return fail(400,"UTC timestamp required");
 return v.replace("T"," ").replace("Z","");
}
async function search(env:Env,request:Request,t:string,staffId:number){
 const q=new URL(request.url).searchParams,from=utc(q.get("from")),to=utc(q.get("to"));
 const span=Date.parse(to.replace(" ","T")+"Z")-Date.parse(from.replace(" ","T")+"Z");
 if(span<=0||span>86400000)return fail(400,"Maximum search window 24 hours");
 const args:(string|number)[]=[from,to],where=["n.mapping_started_at>=?","n.mapping_started_at<?"];
 if(q.has("public_ip")){where.push("n.public_ip=?");args.push(ip(q.get("public_ip")));}
 if(q.has("port")){where.push("n.public_port=?");args.push(int(Number(q.get("port")),1,65535));}
 if(q.has("mac")){const mac=str(q.get("mac"),17).replace(/[:-]/g,"").toUpperCase();if(!/^[A-F0-9]{12}$/.test(mac))return fail(400,"Invalid MAC");where.push("upper(replace(replace(s.caller_id,':',''),'-',''))=?");args.push(mac);}
 if(q.has("pppoe")){where.push("n.pppoe_username=?");args.push(str(q.get("pppoe"),128));}
 if(where.length===2)return fail(400,"Specify IP, port, MAC or PPPoE");
 const format=choice(q.get("format")??"json",["json","csv"]);
 // Join only by recorded router/session identity; never infer a customer by IP alone.
 const sql="SELECT n.id,n.router_id,n.pppoe_username,s.caller_id AS mac,n.private_ip,n.private_port,n.public_ip,n.public_port,n.protocol,n.mapping_started_at,n.mapping_ended_at,s.started_at AS login_utc,s.ended_at AS logout_utc,s.upload_bytes,s.download_bytes FROM network_nat_mappings n LEFT JOIN network_pppoe_sessions s ON s.router_id=n.router_id AND s.session_id=n.session_id WHERE "+where.join(" AND ")+" ORDER BY n.mapping_started_at DESC,n.id DESC LIMIT 1001";
 const records=(await env.DB.prepare(sql).bind(...args).all<Record<string,unknown>>()).results||[];
 const rows=records.slice(0,1000);
 await audit(env.DB,staffId,t,"btrc.forensic."+format,"canonical_nat");
 if(format==="json")return reply({success:true,rows,truncated:records.length>1000,source:"canonical_nat",tenant_id:t});
 const columns=["id","router_id","pppoe_username","mac","private_ip","private_port","public_ip","public_port","protocol","mapping_started_at","mapping_ended_at","login_utc","logout_utc","upload_bytes","download_bytes"];
 const cell=(v:unknown)=>{let s=String(v??"");if(/^[\s]*[=+@-]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
 return new Response([columns.join(","),...rows.map(r=>columns.map(k=>cell(r[k])).join(","))].join("\r\n"),{headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=forensic.csv","X-Result-Truncated":String(records.length>1000)}});
}
export async function logControlLoader({context,request}:LoaderFunctionArgs){
 try{const env=context.cloudflare.env as Env,t=tenant(env),s=await admin(env,request);
 if(new URL(request.url).searchParams.get("op")==="search")return await search(env,request,t,s.staffId);
 // GET is read-only; derive freshness without mutating health state.
 const rows=(await env.DB.prepare("SELECT "+serverFields+" FROM tenant_log_servers WHERE tenant_id=? ORDER BY priority_role DESC,id").bind(t).all()).results||[];
 const fresh=rows.filter(r=>r.status==="online"&&typeof r.last_heartbeat_at==="string"&&Date.parse(r.last_heartbeat_at.replace(" ","T")+"Z")>Date.now()-300000);
 const saved=await policies(env.DB,t);
 return reply({success:true,settings:{...await settings(env.DB,t),...saved.get("tenant")},servers:rows.map(s=>({...s,retention_mode:"legacy",disk_threshold_percent:defaultDiskThreshold,...saved.get(String(s.id))})),selected_server_id:(fresh.find(r=>r.priority_role==="primary")??fresh.find(r=>r.priority_role==="backup"))?.id??null,selection_only:true});
 }catch(e){if(e instanceof Response)return e;return reply({success:false,error:"Log service unavailable"},503);}
}
export async function logControlAction({context,request}:ActionFunctionArgs){
 try{if(request.method!=="POST")return fail(405,"Method not allowed");
 const env=context.cloudflare.env as Env,t=tenant(env),db=env.DB,op=new URL(request.url).searchParams.get("op"),v=await body(request);
 if(op==="heartbeat"){
  const token=request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];if(!token)return fail(401,"Agent authentication required");
  const hash=await digest(token),id=str(v.id,64);
  const applied=int(v.applied_config_version,0,2147483647);
  const row=await db.prepare("SELECT id,config_version FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,id,hash).first<{id:string;config_version:number}>();
  if(!row)return fail(401,"Agent authentication failed");
  if(applied>row.config_version)return fail(409,"Unrecognized configuration revision");
  await db.prepare("UPDATE tenant_log_servers SET detected_lan_ip=?,detected_public_ip=?,status=?,last_heartbeat_at=datetime('now'),applied_config_version=? WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(optionalIp(v.detected_lan_ip),optionalIp(v.detected_public_ip),choice(v.status,["online","degraded"]),applied,t,id,hash).run();
  const own=await db.prepare("SELECT "+serverFields+" FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,id,hash).first();
  if(!own)return fail(401,"Agent registration changed");
  const saved=await policies(db,t),main={...await settings(db,t),...saved.get("tenant")};
  const local:ArchivePolicy={retention_mode:"legacy",retention_days:Number(own.retention_days),disk_threshold_percent:defaultDiskThreshold,...saved.get(id)};
  const effective=effectiveArchivePolicy(local,main);
  const needsUpgrade=v.archive_policy_version!==2&&(saved.has(id)||saved.has("tenant"))&&(effective.retention_mode!=="legacy"||effective.disk_threshold_percent!==defaultDiskThreshold);
  if(needsUpgrade)await db.prepare("UPDATE tenant_log_servers SET status='degraded' WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,id,hash).run();
  return reply({success:true,desired_config:own,settings:needsUpgrade?{...main,local_btrc_disk_log_enabled:0}:main,archive_policy:effective,agent_upgrade_required:needsUpgrade,configuration_delivery:"heartbeat_pull"});
 }
 if(!isSameOrigin(request))return fail(403,"Cross-origin request denied");
 const s=await admin(env,request);
 if(op==="settings"){
  const data={log_module_enabled:flag(v.log_module_enabled),local_btrc_disk_log_enabled:flag(v.local_btrc_disk_log_enabled),max_local_log_gb:int(v.max_local_log_gb,1,100000),retention_days:int(v.retention_days,1,3650),auto_purge_enabled:flag(v.auto_purge_enabled),alert_on_server_offline:flag(v.alert_on_server_offline)};
  await db.batch([db.prepare("INSERT INTO tenant_log_settings(tenant_id,log_module_enabled,local_btrc_disk_log_enabled,max_local_log_gb,retention_days,auto_purge_enabled,alert_on_server_offline) VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET log_module_enabled=excluded.log_module_enabled,local_btrc_disk_log_enabled=excluded.local_btrc_disk_log_enabled,max_local_log_gb=excluded.max_local_log_gb,retention_days=excluded.retention_days,auto_purge_enabled=excluded.auto_purge_enabled,alert_on_server_offline=excluded.alert_on_server_offline,updated_at=datetime('now')").bind(t,...Object.values(data)),...(v.retention_mode===undefined?[]:[policyWrite(db,t,"tenant",v,data.retention_days)]),db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'btrc.log.settings','btrc','log_configuration',?,?)").bind(s.staffId,t,JSON.stringify({...data,retention_mode:v.retention_mode,disk_threshold_percent:v.disk_threshold_percent}))]);
  return reply({success:true,settings:data,agent_applied:false});
 }
 if(op==="health"){const result=await health(db,t);return reply({success:true,...result,alert_delivery:"pending_integration"});}
 if(op==="pair"||op==="configure"){
  const name=str(v.server_name,80),os=choice(v.os_type,["windows","ubuntu_linux","docker","external_syslog"]),mode=choice(v.connection_mode,["local_lan","remote_public"]),bind=ip(v.listen_bind_ip),port=int(v.syslog_port,1,65535),query=int(v.query_api_port,1,65535),priority=choice(v.priority_role,["primary","backup"]),cap=int(v.max_storage_gb,1,100000),days=int(v.retention_days,1,3650);
  if(op==="pair"){
   const root=env.LOG_PAIRING_ROOT_KEY;if(!root||! /^[a-f0-9]{64}$/i.test(root))return fail(503,"Pairing vault unavailable");
   const id=crypto.randomUUID(),token=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
   const encrypted=await encryptMerchant({token},root,["log:"+id,0,null,"pairing",t]);
   await db.batch([db.prepare("INSERT OR IGNORE INTO tenant_log_settings(tenant_id,retention_days) VALUES(?,?)").bind(t,defaultArchiveDays),db.prepare("INSERT INTO tenant_log_servers(id,tenant_id,server_name,os_type,connection_mode,listen_bind_ip,syslog_port,query_api_port,pairing_tag_token_encrypted,pairing_token_digest,priority_role,max_storage_gb,retention_days) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,t,name,os,mode,bind,port,query,JSON.stringify(encrypted),await digest(token),priority,cap,days),...(v.retention_mode===undefined?[]:[policyWrite(db,t,id,v,days)]),db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'btrc.log.pair','btrc','log_configuration',?,?)").bind(s.staffId,id,JSON.stringify({tenant_id:t}))]);
   return reply({success:true,id,pairing_token:token,agent_verified:false},201);
  }
  const id=str(v.id,64),version=int(v.config_version,1,2147483646);
  const update=db.prepare("UPDATE tenant_log_servers SET server_name=?,os_type=?,connection_mode=?,listen_bind_ip=?,syslog_port=?,query_api_port=?,priority_role=?,max_storage_gb=?,retention_days=?,config_version=config_version+1 WHERE tenant_id=? AND id=? AND config_version=?").bind(name,os,mode,bind,port,query,priority,cap,days,t,id,version);
  const [result]=await db.batch([update,...(v.retention_mode===undefined?[]:[policyWrite(db,t,id,v,days,true)]),db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'btrc.log.configure','btrc','log_configuration',?,? WHERE changes()=1").bind(s.staffId,id,JSON.stringify({tenant_id:t,retention_mode:v.retention_mode,retention_days:days,disk_threshold_percent:v.disk_threshold_percent}))]);
  if(Number(result.meta.changes)!==1)return fail(409,"Configuration changed or server unavailable");
  return reply({success:true,config_version:version+1,agent_applied:false});
 }
 return fail(400,"Unsupported log operation");
 }catch(e){if(e instanceof Response)return e;return reply({success:false,error:"Log operation unavailable"},503);}
}
