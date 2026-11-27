import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {defaultCollectorPolicy,nextCollectorPolicy,publicCollectorPolicy,readCollectorPolicy,validTenant,type StoredCollectorPolicy} from "../lib/dnsb-collector-policy";

// The same settings record remains the single canonical source. Legacy
// clients can read a projection but cannot overwrite a multi-slot revision.
const KEY="dnsb_collector_local_draft_v1";
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const admin=(s:Awaited<ReturnType<typeof getStaffSession>>)=>!!s&&(s.role==="admin"||s.role==="super_admin");
const initial={name:"Local DNSB-LOG",host:"",port:443,auth_type:"password",username:"",tls:true,primary_requested:true};
type CollectorEnv=AuthEnv&{DNSB_COLLECTOR_VAULT_KEY?:string};
function validate(value:unknown){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).some(k=>!(k in initial)))return null;
 if(typeof v.name!=="string"||!v.name.trim()||v.name.length>80)return null;
 if(typeof v.host!=="string"||v.host.length>253||!(!v.host||/^(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])$/.test(v.host)))return null;
 if(!Number.isSafeInteger(v.port)||Number(v.port)<1||Number(v.port)>65535)return null;
 if(v.auth_type!=="password"&&v.auth_type!=="token")return null;
 if(typeof v.username!=="string"||v.username.length>100)return null;
 if(v.tls!==true||typeof v.primary_requested!=="boolean")return null;
 return {name:v.name.trim(),host:v.host.trim(),port:Number(v.port),auth_type:v.auth_type,username:v.username.trim(),tls:true,primary_requested:v.primary_requested};
}
async function tenant(db:D1Database){
 try{const row=await db.prepare("SELECT tenant_id FROM nms_connection_tenant WHERE singleton=1").first<{tenant_id:string}>();return validTenant(row?.tenant_id)?row.tenant_id:null;}catch{return null;}
}
async function stored(db:D1Database){return db.prepare("SELECT value,updated_at FROM settings WHERE key=?").bind(KEY).first<{value:string;updated_at:string}>();}
function parse(raw:string|null){return raw===null?null:JSON.parse(raw);}
function multi(v:unknown):boolean{return !!v&&typeof v==="object"&&Object.hasOwn(v,"schema");}
function draft(v:unknown,tenantId:string):StoredCollectorPolicy{
 if(multi(v))return readCollectorPolicy(v,tenantId);
 const policy=defaultCollectorPolicy();
 if(v!==null){const legacy=validate(v);if(!legacy)throw Error("Invalid previous collector draft");
  policy.slots[0]={...policy.slots[0],name:legacy.name,host:legacy.host.toLowerCase(),port:legacy.port,username:legacy.username};
 }
 return {schema:2,tenantId,revision:0,policy,credentials:{}};
}
function legacyView(v:StoredCollectorPolicy){
 const first=v.policy.slots[0];return {...initial,name:first.name,host:first.host,port:first.port??initial.port,username:first.username,primary_requested:first.requested};
}
const tenantNeeded=()=>reply({success:false,error:"Verified tenant binding required for four-slot settings",code:"tenant_binding_required"},409);
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as CollectorEnv,staff=await getStaffSession(env,request);
 if(!staff)return reply({success:false,error:"Authentication required"},401);
 if(!admin(staff))return reply({success:false,error:"Admin only"},403);
 const row=await stored(env.DB);
 try{
  const v=parse(row?.value??null);
  if(new URL(request.url).searchParams.get("view")==="slots"||multi(v)){
   const id=await tenant(env.DB);if(!id)return tenantNeeded();
   const state=draft(v,id);
   if(new URL(request.url).searchParams.get("view")==="slots")return reply({success:true,...publicCollectorPolicy(state),mode:"draft_only",verified:false,activated:false,sync_available:false});
   return reply({success:true,config:legacyView(state),updated_at:row?.updated_at||null,connection_status:"not_configured",verified:false,primary_active:false,mode:"draft_only"});
  }
  return reply({success:true,config:validate(v)||initial,updated_at:row?.updated_at||null,connection_status:"not_configured",verified:false,primary_active:false,mode:"draft_only"});
 }catch{return reply({success:false,error:"Collector configuration requires reconciliation"},409);}
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return reply({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return reply({success:false,error:"Cross-origin request denied"},403);
 if(!request.headers.get("content-type")?.includes("application/json"))return reply({success:false,error:"JSON required"},415);
 const env=context.cloudflare.env as CollectorEnv,staff=await getStaffSession(env,request);
 if(!staff)return reply({success:false,error:"Authentication required"},401);
 if(!admin(staff))return reply({success:false,error:"Admin only"},403);
 const length=Number(request.headers.get("content-length")||0);
 if(length>32768)return reply({success:false,error:"Payload too large"},413);
 const raw=await request.text();if(new TextEncoder().encode(raw).length>32768)return reply({success:false,error:"Payload too large"},413);
 let value:unknown;try{value=JSON.parse(raw)}catch{return reply({success:false,error:"Invalid JSON"},400);}
 const prior=await stored(env.DB);
 try{
  const v=parse(prior?.value??null);
  if(value&&typeof value==="object"&&Object.hasOwn(value,"op")){
   const body=value as Record<string,unknown>;
   if(body.op!=="save_slots"||Object.keys(body).some(k=>!["op","revision","policy","secrets"].includes(k)))return reply({success:false,error:"Unsupported collector operation"},400);
   const id=await tenant(env.DB);if(!id)return tenantNeeded();
   const before=draft(v,id);
   if(body.revision!==before.revision)return reply({success:false,error:"Collector settings changed; reload before saving"},409);
   const after=await nextCollectorPolicy(before,id,body.policy,body.secrets,env.DNSB_COLLECTOR_VAULT_KEY||"");
   const serialized=JSON.stringify(after),safeBefore=JSON.stringify(publicCollectorPolicy(before)),safeAfter=JSON.stringify(publicCollectorPolicy(after));
   // Compare-and-set on the previous exact record AND trusted tenant marker
   // inside the same atomic D1 batch. Audit contains only safe projections.
   const mutation=prior
    ?env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?)").bind(serialized,KEY,prior.value,id)
    :env.DB.prepare("INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE EXISTS(SELECT 1 FROM nms_connection_tenant WHERE singleton=1 AND tenant_id=?) ON CONFLICT(key) DO NOTHING").bind(KEY,serialized,id);
   const result=await env.DB.batch([mutation,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'dnsb.collector.slots.draft.update','btrc','configuration',?,?,? WHERE changes()=1").bind(staff.staffId,KEY,safeBefore,safeAfter)]);
   if(result[0].meta.changes!==1)return reply({success:false,error:"Collector settings changed; reload before saving"},409);
   return reply({success:true,...publicCollectorPolicy(after),mode:"draft_only",verified:false,activated:false,sync_available:false});
  }
  if(multi(v))return reply({success:false,error:"Use the current four-slot editor; legacy writes cannot replace it"},409);
  const config=validate(value);if(!config)return reply({success:false,error:"Invalid fields; passwords and tokens must not be submitted to this draft endpoint"},400);
  const mutation=prior
   ?env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(JSON.stringify(config),KEY,prior.value)
   :env.DB.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(KEY,JSON.stringify(config));
  const result=await env.DB.batch([mutation,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'dnsb.collector.draft.update','btrc','configuration',?,?,? WHERE changes()=1").bind(staff.staffId,KEY,prior?.value||null,JSON.stringify(config))]);
  if(result[0].meta.changes!==1)return reply({success:false,error:"Collector settings changed; reload before saving"},409);
  return reply({success:true,config,mode:"draft_only",verified:false,primary_active:false,message:"Collector draft saved. No connection, credentials, routing, or failover changed."});
 }catch{return reply({success:false,error:"Collector draft rejected; check configuration, tenant enrollment and encrypted vault availability"},400);}
}
