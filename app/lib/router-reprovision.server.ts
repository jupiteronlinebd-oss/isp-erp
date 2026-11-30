import {canManageFeatures} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import {prepareMikrotikAgentCommand} from "../../workers/lib/mikrotik-agent";
import type {AuthEnv,StaffSession} from "./auth.server";

const eligible=`FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers target ON target.id=? AND target.is_active=1 AND target.connection_mode='router_agent'
 LEFT JOIN erp_mikrotik_routers old ON old.id=coalesce(nullif(c.mikrotik_router_id,0),nullif(p.mikrotik_router_id,0))
 WHERE c.archived_at IS NULL AND lower(c.protocol_type)='pppoe' AND length(trim(c.username))>0
 AND c.pppoe_secret_ciphertext IS NOT NULL AND length(trim(c.pppoe_secret_ciphertext))>0
 AND (old.id IS NULL AND coalesce(nullif(c.mikrotik_router_id,0),nullif(p.mikrotik_router_id,0)) IS NULL
 OR (old.id<>target.id AND target.branch_id IS old.branch_id AND target.pop_id IS old.pop_id
 AND (old.is_active=0 OR EXISTS(SELECT 1 FROM router_maintenance_policies mp JOIN reseller_wallet_installation t ON t.tenant_id=mp.tenant_id WHERE mp.router_id=old.id AND mp.paused=1))))
 AND NOT EXISTS(SELECT 1 FROM customer_network_devices cd WHERE cd.customer_id=c.id AND cd.status<>'retired' AND cd.router_id IS NOT NULL AND cd.router_id IS NOT old.id)
 AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(trim(other.username))=lower(trim(c.username)))
 AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.customer_id=c.id AND q.status='claimed')
 AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=target.id AND t.is_active=1)
 AND EXISTS(SELECT 1 FROM mikrotik_ppp_profiles prof WHERE prof.router_id=target.id AND prof.profile_name=coalesce(nullif(trim(c.mikrotik_profile),''),nullif(trim(p.mikrotik_profile_name),'')))`;

export async function routerCandidates(env:AuthEnv,actor:StaffSession,target:number,after:number,source?:number){
 if(!await canManageFeatures(env,actor))throw new Response("Main ISP administrator required",{status:403});
 await installationTenant(env);
 if(!Number.isSafeInteger(after)||after<0)throw new Response("Invalid cursor",{status:400});
 return (await env.DB.prepare("SELECT c.id,c.client_code,c.name,old.id AS source,old.name AS source_name "+eligible+" AND c.id>?"+(source?" AND old.id=?":"")+" ORDER BY c.id LIMIT 50").bind(target,after,...(source?[source]:[])).all<{id:number;client_code:string;name:string;source:number|null;source_name:string|null}>()).results;
}

export async function moveCustomers(env:AuthEnv,actor:StaffSession,target:number,rows:{id:number;source:number|null}[],automatic?:{source:number;revision:number}){
 if(!await canManageFeatures(env,actor))throw new Response("Main ISP administrator required",{status:403});
 const tenant=await installationTenant(env),db=env.DB;
 if(!Array.isArray(rows)||!rows.length||rows.length>25||rows.some(r=>!r||!Number.isSafeInteger(r.id)||r.id<=0||(r.source!==null&&(!Number.isSafeInteger(r.source)||r.source<=0)))||new Set(rows.map(r=>r.id)).size!==rows.length)throw new Response("Select 1 to 25 customers",{status:400});
 const statements=[];
 for(const row of rows){
  const token=crypto.randomUUID();
  // The insert captures the source and desired profile before changing either assignment.
  statements.push(db.prepare(`INSERT INTO router_reprovision_moves(move_id,tenant_id,customer_id,source_id,target_id,profile,actor_id)
    SELECT ?,?,c.id,old.id,target.id,coalesce(nullif(trim(c.mikrotik_profile),''),trim(p.mikrotik_profile_name)),? `+eligible+" AND c.id=? AND old.id IS ?"+(automatic?" AND old.is_active=0 AND EXISTS(SELECT 1 FROM router_standby_policies standby JOIN staff admin ON admin.id=standby.owner_id AND admin.is_active=1 AND admin.role IN ('admin','super_admin') WHERE standby.source_id=old.id AND standby.target_id=target.id AND standby.mode='auto' AND standby.tenant_id=? AND standby.revision=?)":"")).bind(token,tenant,actor.staffId,target,row.id,row.source,...(automatic?[tenant,automatic.revision]:[])));
  statements.push(db.prepare("UPDATE customers SET mikrotik_router_id=?,mikrotik_profile=(SELECT profile FROM router_reprovision_moves WHERE move_id=?) WHERE id=? AND EXISTS(SELECT 1 FROM router_reprovision_moves WHERE move_id=?)").bind(target,token,row.id,token));
  statements.push(prepareMikrotikAgentCommand(db,target,row.id,false,true));
  statements.push(db.prepare("UPDATE customer_network_devices SET router_id=? WHERE customer_id=? AND router_id=? AND status<>'retired' AND EXISTS(SELECT 1 FROM router_reprovision_moves WHERE move_id=?)").bind(target,row.id,row.source,token));
 }
 const result=await db.batch(statements);
 return result.filter((r,i)=>i%4===0&&r.meta.changes===1).length;
}

type Standby={source_id:number;target_id:number;mode:"manual"|"auto";delay_minutes:number;owner_id:number;outage_since_ms:number|null;revision:number};
export async function standbySettings(env:AuthEnv,actor:StaffSession,target:number){
 if(!await canManageFeatures(env,actor))return null;
 const tenant=await installationTenant(env);
 const [sources,plans]=await Promise.all([env.DB.prepare("SELECT r.id,r.name FROM erp_mikrotik_routers r JOIN erp_mikrotik_routers t ON t.id=? AND t.branch_id IS r.branch_id AND t.pop_id IS r.pop_id WHERE r.id<>t.id ORDER BY r.name").bind(target).all<{id:number;name:string}>(),
  env.DB.prepare("SELECT source_id,target_id,mode,delay_minutes,owner_id,outage_since_ms,revision FROM router_standby_policies WHERE tenant_id=? AND target_id=?").bind(tenant,target).all<Standby>()]);
 return {sources:sources.results,plans:plans.results};
}
export async function saveStandby(env:AuthEnv,actor:StaffSession,target:number,source:number,mode:string,delay:number,revision:number){
 const settings=await standbySettings(env,actor,target);
 if(!settings||!settings.sources.some(s=>s.id===source)||!["manual","auto"].includes(mode)||!Number.isInteger(delay)||delay<1||delay>1440||!Number.isSafeInteger(revision)||revision<0)throw new Response("Invalid standby assignment",{status:400});
 const db=env.DB,tenant=await installationTenant(env);
 const write=revision===0?db.prepare("INSERT INTO router_standby_policies(tenant_id,source_id,target_id,mode,delay_minutes,owner_id) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING").bind(tenant,source,target,mode,delay,actor.staffId):
 db.prepare("UPDATE router_standby_policies SET mode=?,delay_minutes=?,owner_id=?,outage_since_ms=NULL,revision=revision+1 WHERE tenant_id=? AND source_id=? AND target_id=? AND revision=?").bind(mode,delay,actor.staffId,tenant,source,target,revision);
 const [r]=await db.batch([write,db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.standby','network','router',?,? WHERE changes()=1").bind(actor.staffId,String(source),JSON.stringify({target,mode,delay}))]);
 if(!r.meta.changes)throw new Response("Source already assigned or policy changed",{status:409});
}
export async function tickStandby(env:AuthEnv,now:number){
 const db=env.DB;
 if(!await db.prepare("SELECT 1 FROM sqlite_master WHERE name='router_standby_policies'").first())return;
 const tenant=await installationTenant(env);
 const plans=await db.prepare("SELECT p.*,s.role FROM router_standby_policies p JOIN staff s ON s.id=p.owner_id AND s.is_active=1 WHERE p.tenant_id=? AND p.mode='auto' AND s.role IN ('admin','super_admin')").bind(tenant).all<Standby&{role:string}>();
 for(const p of plans.results){
  const actor={staffId:p.owner_id,role:p.role} as StaffSession;
  if(!await canManageFeatures(env,actor))continue;
  // Lack of a heartbeat alone cannot fence the old router. Require the inventory owner to retire the source.
  const safe=await db.prepare("SELECT 1 FROM erp_mikrotik_routers s JOIN erp_mikrotik_routers t ON t.id=? AND t.branch_id IS s.branch_id AND t.pop_id IS s.pop_id AND t.is_active=1 AND t.connection_mode='router_agent' WHERE s.id=? AND s.is_active=0 AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens a WHERE a.router_id=t.id AND a.is_active=1 AND julianday(a.last_seen_at) BETWEEN julianday('now','-45 seconds') AND julianday('now')) AND NOT EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens a WHERE a.router_id=s.id AND a.is_active=1 AND julianday(a.last_seen_at)>=julianday('now','-5 minutes'))").bind(p.target_id,p.source_id).first();
  if(!safe||p.outage_since_ms===null){
   if(safe||p.outage_since_ms!==null)await db.prepare("UPDATE router_standby_policies SET outage_since_ms=? WHERE tenant_id=? AND source_id=? AND revision=? AND outage_since_ms IS ?").bind(safe?now:null,tenant,p.source_id,p.revision,p.outage_since_ms).run();
   continue;
  }
  if(now-p.outage_since_ms<p.delay_minutes*60000)continue;
  const rows=await routerCandidates(env,actor,p.target_id,0,p.source_id);
  if(rows.length)await moveCustomers(env,actor,p.target_id,rows.slice(0,25),{source:p.source_id,revision:p.revision});
 }
}
