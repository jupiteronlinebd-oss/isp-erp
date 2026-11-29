import {readConflictPolicy,reconcileSecret,quarantine,RouterConflict,type ConflictMode} from "./router-conflict.server";
import {routerMaintenance} from "./router-maintenance.server";
import { decryptRouterPassword, routerHostIsPublic } from "./mikrotik-credentials.server";
import { decryptPppoeSecret } from "./pppoe-secret.server";

export const modeKeys = ["direct_rest", "tunnel_rest", "outbound_agent"] as const;
export type ModeKey = typeof modeKeys[number];
export type RouteMode = {
  mode_key: ModeKey; enabled: number; priority: number; endpoint_url: string | null;
  rest_username: string | null; rest_ciphertext: string | null; health_status: string;
  updated_at:string; last_checked_at: string | null; last_error: string | null; latency_ms: number | null; is_active_route: number;
};
export type Router = {id:number; name:string; host:string; username:string; password_ciphertext:string;
  connection_mode:string; agent_last_seen:string | null};
export type CascadeEnv = {DB:D1Database; NID_ENCRYPTION_KEY?:string; PPPOE_ENCRYPTION_KEY?:string};

export function endpointUrl(value:unknown) {
  if (typeof value !== "string" || value.length > 300) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password || u.hash || u.search ||
        !routerHostIsPublic(u.hostname) || u.hostname.endsWith(".invalid") || !/^\/rest\/?$/.test(u.pathname)) return null;
    return u.origin + "/rest";
  } catch { return null; }
}
export function agentOnline(seen:string | null, now=Date.now()) {
  if (!seen) return false;
  const age=now-Date.parse(seen.includes("T") ? seen : seen.replace(" ","T")+"Z");
  return age>=0 && age<=45000;
}
export async function modesFor(db:D1Database,routerId:number):Promise<RouteMode[]> {
  try {
    return (await db.prepare("SELECT * FROM mikrotik_router_connection_modes WHERE router_id=? ORDER BY priority")
      .bind(routerId).all<RouteMode>()).results;
  } catch(error) {
    if (/no such table: (?:main\.)?mikrotik_router_connection_modes/i.test(String(error))) return [];
    throw error;
  }
}
export async function routerFor(db:D1Database,id:number) {
  return db.prepare(`SELECT r.id,r.name,r.host,r.username,r.password_ciphertext,r.connection_mode,
    t.last_seen_at AS agent_last_seen FROM erp_mikrotik_routers r LEFT JOIN mikrotik_router_agent_tokens t
    ON t.router_id=r.id AND t.is_active=1 WHERE r.is_active=1 AND r.id=?`).bind(id).first<Router>();
}
export function exposedModes(rows:RouteMode[], router:Router) {
  return modeKeys.map((key,index)=>{
    const row=rows.find(r=>r.mode_key===key);
    const agent=key==="outbound_agent";
    const enabled=row?.enabled ?? Number(agent && router.connection_mode==="router_agent");
    const endpoint=row?.endpoint_url ?? (key==="direct_rest"?endpointUrl("https://"+router.host+"/rest"):null);
    const stale=row?.last_checked_at && Date.now()-Date.parse(row.last_checked_at.replace(" ","T")+"Z")>90000;
    const status=agent ? (agentOnline(router.agent_last_seen)?"connected":"disconnected") : stale?"stale":row?.health_status || "not_tested";
    return {mode_key:key,enabled,priority:row?.priority ?? index+1,endpoint_url:endpoint,health_status:status,
      last_seen_at:agent?router.agent_last_seen:null,last_checked_at:row?.last_checked_at ?? null,
      latency_ms:row?.latency_ms ?? null,last_error:row?.last_error ?? null,
      is_active_route:Number(Boolean(enabled && row?.is_active_route && status==="connected"))};
  });
}
type Rest = (path:string,method?:string,body?:Record<string,string>)=>Promise<any>;
export async function withRest<T>(env:CascadeEnv,router:Router,mode:RouteMode,work:(call:Rest)=>Promise<T>) {
  const endpoint=endpointUrl(mode.endpoint_url);
  if (!endpoint) throw Error("Invalid REST endpoint");
  const useInventory=!mode.rest_ciphertext && endpoint===endpointUrl("https://"+router.host+"/rest");
  if (!useInventory && !mode.rest_ciphertext) throw Error("REST credentials required for this endpoint");
  const secret=await decryptRouterPassword(useInventory?router.password_ciphertext:mode.rest_ciphertext!,env.NID_ENCRYPTION_KEY);
  const username=useInventory?router.username:mode.rest_username;
  const bytes=new TextEncoder().encode(username+":"+secret);
  const headers={Authorization:"Basic "+btoa(Array.from(bytes,b=>String.fromCharCode(b)).join("")),
    Accept:"application/json","Content-Type":"application/json"};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3000);
  try {
    return await work(async(path,method="GET",body)=>{
      let r:Response;
      try {
        r=await fetch(endpoint+path,{method,headers,body:body?JSON.stringify(body):undefined,
          redirect:"error",signal:controller.signal});
      } catch {throw Error(controller.signal.aborted?"REST timed out after 3 seconds":"REST endpoint unreachable");}
      if (!r.ok) throw Error("Router REST HTTP "+r.status);
      if (r.status===204 || method==="DELETE")return null;
      return r.json();
    });
  } finally {clearTimeout(timer);}
}
function failure(error:unknown) {
  const message=error instanceof Error?error.message:"";
  return /^(Router REST HTTP \d{3}|REST timed out after 3 seconds|REST endpoint unreachable|REST credentials required for this endpoint)$/.test(message)
    ?message:"Router did not confirm the requested operation";
}
async function recordHealth(db:D1Database,id:number,mode:RouteMode,error:string|null,latency:number|null,applied=false) {
  const status=error ? (/unreachable|timed out/.test(error)?"unreachable":"disconnected") : "connected";
  const same="router_id=? AND mode_key=? AND endpoint_url IS ? AND updated_at=? AND enabled=1";
  const config=mode.updated_at;
  const update=db.prepare(`UPDATE mikrotik_router_connection_modes SET health_status=?,last_error=?,latency_ms=?,
    last_checked_at=datetime('now'),is_active_route=CASE WHEN ? THEN 1 WHEN ? IS NOT NULL THEN 0 ELSE is_active_route END WHERE ${same}`)
    .bind(status,error,latency,applied?1:0,error,id,mode.mode_key,mode.endpoint_url,config);
  if(applied) await db.batch([db.prepare(`UPDATE mikrotik_router_connection_modes SET is_active_route=0 WHERE router_id=?
      AND EXISTS(SELECT 1 FROM mikrotik_router_connection_modes WHERE ${same})`).bind(id,id,mode.mode_key,mode.endpoint_url,config),update]);
  else await update.run();
}
export async function probeModes(env:CascadeEnv,router:Router,rows:RouteMode[]) {
  await Promise.all(rows.filter(m=>m.enabled&&m.mode_key!=="outbound_agent").map(async mode=>{
    const start=Date.now();let error:string|null=null;
    try {
      const result=await withRest(env,router,mode,call=>call("/system/resource?.proplist=version"));
      if(typeof (Array.isArray(result)?result[0]:result)?.version!=="string")throw Error("Invalid RouterOS resource");
    } catch(e){error=failure(e);}
    await recordHealth(env.DB,router.id,mode,error,error?null:Date.now()-start);
  }));
}
class AccountConflict extends Error {}
type Subject={customerId:number;username:string;enabled:boolean;create:boolean;profile?:string; ciphertext?:string|null};
async function applyPppoe(call:Rest,subject:Subject,env:CascadeEnv,router:number,mode:ConflictMode|null) {
  const marker="JupiterBD ERP customer "+subject.customerId;
  const fields="?.proplist=.id,name,service,disabled,profile,comment"+(mode?",caller-id,password":"")+"&name="+encodeURIComponent(subject.username);
  const list=()=>call("/ppp/secret"+fields);
  const initial=await list();
  if(!Array.isArray(initial)||initial.length>1)throw new AccountConflict("Ambiguous secret");
  const existing=initial[0],disabled=subject.enabled?"false":"true";
  if(existing){
    if(existing.name!==subject.username || !["pppoe","any"].includes(existing.service) || !/^\*[0-9a-f]+$/i.test(existing[".id"]))throw new AccountConflict("Invalid secret");
    if(!mode && subject.create && (existing.profile!==subject.profile || existing.comment!==marker))throw new AccountConflict("Existing account does not match the provisioning request");
    const changes=mode?await reconcileSecret(env,router,mode,subject,existing):String(existing.disabled)!==disabled?{disabled}:null;
    if(changes&&Object.keys(changes).length)await call("/ppp/secret/"+encodeURIComponent(existing[".id"]),"PATCH",changes);
  } else {
    if(mode&&(mode==="quarantine"||mode==="router"||await env.DB.prepare("SELECT 1 FROM router_secret_bindings WHERE router_id=? AND customer_id=?").bind(router,subject.customerId).first()))return quarantine(env.DB,router,subject.customerId,"Bound account missing or creation not permitted");
    if(!subject.create||!subject.ciphertext||!subject.profile)throw Error("Missing provisioning data");
    const password=await decryptPppoeSecret(subject.ciphertext,env.PPPOE_ENCRYPTION_KEY);
    await call("/ppp/secret","PUT",{name:subject.username,password,service:"pppoe",profile:subject.profile,comment:marker,disabled});
  }
  if(!subject.enabled&&mode!=="router"&&mode!=="quarantine"){
    const sessions=await call("/ppp/active?.proplist=.id,name,service&name="+encodeURIComponent(subject.username)+"&service=pppoe");
    if(!Array.isArray(sessions))throw Error("Invalid active sessions");
    for(const session of sessions){
      if(session.name!==subject.username || session.service!=="pppoe" || !/^\*[0-9a-f]+$/i.test(session[".id"]))throw Error("Invalid session");
      await call("/ppp/active/"+encodeURIComponent(session[".id"]),"DELETE");
    }
  }
  const verified=await list();
  if(!Array.isArray(verified)||verified.length!==1||verified[0].name!==subject.username||
     !["pppoe","any"].includes(verified[0].service)||String(verified[0].disabled)!==disabled||
     ((!mode||mode==="erp"||mode==="hybrid")&&subject.create&&verified[0].profile!==subject.profile))throw Error("Readback mismatch");
  if(mode&&!existing)await reconcileSecret(env,router,mode,subject,verified[0]);
}
export async function dispatchPppoe(env:CascadeEnv,router:Router,rows:RouteMode[],subject:Subject,queue:()=>Promise<boolean>) {
  if((await routerMaintenance(env.DB,router.id)).paused){
    // Retain the current intent even when the agent has gone offline.
    await dbQueueMaintenance(env.DB,router.id,subject.customerId);
    return "queued";
  }
  const policy=await readConflictPolicy(env.DB,router.id);
  for (const mode of [...rows].sort((a,b)=>a.priority-b.priority)) {
    if (!mode.enabled) continue;
    if (mode.mode_key==="outbound_agent") {
      if(!policy&&agentOnline(router.agent_last_seen) && await queue()) return "queued";
      continue;
    }
    const start=Date.now();let error:string|null=null;
    try {await withRest(env,router,mode,call=>applyPppoe(call,subject,env,router.id,policy?.mode??null));}
    catch(e){if(e instanceof AccountConflict||e instanceof RouterConflict)return "failed";error=failure(e);}
    await recordHealth(env.DB,router.id,mode,error,error?null:Date.now()-start,!error);
    if(!error)return "applied";
  }
  return "failed";
}

async function dbQueueMaintenance(db:D1Database,routerId:number,customerId:number){
  await db.prepare(`INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
   SELECT ?,?,'sync','pending' WHERE NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands
   WHERE router_id=? AND customer_id=? AND status='pending')`).bind(routerId,customerId,routerId,customerId).run();
}
export async function queueCascade(db:D1Database,routerId:number,customerId:number) {
  const results=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
      SELECT ?,?,'sync','pending' WHERE EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens WHERE router_id=?
      AND is_active=1 AND last_seen_at>=datetime('now','-45 seconds')) AND NOT EXISTS(SELECT 1 FROM
      mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed'))`)
      .bind(routerId,customerId,routerId,routerId,customerId),
    db.prepare("SELECT id FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed') LIMIT 1")
      .bind(routerId,customerId)
  ]);
  return results[1].results.length===1;
}
export async function withCustomerDispatch(db:D1Database,customerId:number,work:()=>Promise<Response>) {
  const token=crypto.randomUUID();
  const lock=await db.prepare(`INSERT INTO mikrotik_dispatch_locks(customer_id,token,expires_at) VALUES(?,?,datetime('now','+60 seconds'))
    ON CONFLICT(customer_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
    WHERE mikrotik_dispatch_locks.expires_at<=datetime('now')`).bind(customerId,token).run();
  if(!lock.meta.changes)return Response.json({success:false,error:"A router operation for this customer is in progress"},{status:409});
  try{return await work();}finally{await db.prepare("DELETE FROM mikrotik_dispatch_locks WHERE customer_id=? AND token=?").bind(customerId,token).run();}
}
