import {getStaffSession,hasPermission,type AuthEnv,safeSecretEqual} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
export type RecoveryEnv=AuthEnv&{RECOVERY_AGENT_TOKEN?:string};
export type Job={id:string;kind:string;archive:string|null;state:string;created_ms:number;finished_ms:number|null;detail:string|null;lease?:string};
export function linked(env:RecoveryEnv){return !!env.RECOVERY_AGENT_TOKEN&&env.RECOVERY_AGENT_TOKEN.length>=32}
export async function recoveryAccess(env:RecoveryEnv,request:Request){
 const user=await getStaffSession(env,request,false,{throwOnError:true});
 if(!user||!hasPermission(user,"backup.view")||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(user.staffId).first())throw new Response("Backup permission required",{status:user?403:401});
 const connected=linked(env);
 if(!connected&&request.method!=="GET"&&request.method!=="HEAD")throw new Response("Configure the recovery agent first",{status:409});
 return {user,connected,tenant:await installationTenant(env),manage:hasPermission(user,"backup.manage"),restore:hasPermission(user,"backup.restore")};
}
export async function agent(env:RecoveryEnv,request:Request,data:Record<string,unknown>){
 if(!linked(env)||!safeSecretEqual(request.headers.get("Authorization")||"","Bearer "+env.RECOVERY_AGENT_TOKEN))throw new Response("Unauthorized",{status:401});
 const tenant=await installationTenant(env),now=Date.now();if(data.tenant!==tenant)throw new Response("Installation mismatch",{status:403});
 if(data.op==="renew"){
  const r=await env.DB.prepare("UPDATE recovery_agent_jobs SET lease_until=? WHERE tenant_id=? AND id=? AND state='running' AND lease=?").bind(now+3600000,tenant,data.job,data.lease).run();
  return {accepted:r.meta.changes===1};
 }
 if(data.op==="finish"){
  const ok=data.ok===true,detail=String(data.detail||"").slice(0,160);
  const result=await env.DB.prepare("UPDATE recovery_agent_jobs SET state=?,finished_ms=?,detail=?,lease=NULL,lease_until=NULL WHERE tenant_id=? AND id=? AND state='running' AND lease=?").bind(ok?"verified":"failed",now,detail,tenant,data.job,data.lease).run();return {accepted:result.meta.changes===1};
 }
 if(data.op!=="claim")throw new Response("Invalid operation",{status:400});
 const uuid=(v:unknown)=>typeof v==="string"&&/^[a-f0-9-]{36}$/.test(v)?v:null;
 const free=Number(data.free);if(!Number.isSafeInteger(free)||free<0)throw new Response("Invalid health record",{status:400});
 const id=crypto.randomUUID(),lease=crypto.randomUUID();
 const [,,,claim]=await env.DB.batch([
 env.DB.prepare("INSERT INTO recovery_agent_policy(tenant_id,last_seen,free_bytes,active_archive,previous_archive) VALUES(?,?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET last_seen=excluded.last_seen,free_bytes=excluded.free_bytes,active_archive=excluded.active_archive,previous_archive=excluded.previous_archive").bind(tenant,now,free,uuid(data.active),uuid(data.previous)),
 env.DB.prepare("INSERT INTO recovery_agent_jobs(id,tenant_id,kind,created_ms) SELECT ?,tenant_id,'backup',? FROM recovery_agent_policy p WHERE p.tenant_id=? AND interval_hours>0 AND last_queued<=?-interval_hours*3600000 AND NOT EXISTS(SELECT 1 FROM recovery_agent_jobs j WHERE j.tenant_id=p.tenant_id AND j.kind='backup' AND j.state IN ('queued','running'))").bind(id,now,tenant,now),
 env.DB.prepare("UPDATE recovery_agent_policy SET last_queued=? WHERE tenant_id=? AND EXISTS(SELECT 1 FROM recovery_agent_jobs WHERE id=?)").bind(now,tenant,id),
 env.DB.prepare("UPDATE recovery_agent_jobs SET state='running',lease=?,lease_until=? WHERE id=(SELECT id FROM recovery_agent_jobs WHERE tenant_id=? AND (state='queued' OR (state='running' AND lease_until<?)) AND NOT EXISTS(SELECT 1 FROM recovery_agent_jobs x WHERE x.tenant_id=? AND x.state='running' AND x.lease_until>=?) ORDER BY created_ms,id LIMIT 1) RETURNING id,kind,archive,lease").bind(lease,now+3600000,tenant,now,tenant,now)]);
 return {job:claim.results[0]||null};
}
