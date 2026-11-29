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

export async function routerCandidates(env:AuthEnv,actor:StaffSession,target:number,after:number){
 if(!await canManageFeatures(env,actor))throw new Response("Main ISP administrator required",{status:403});
 await installationTenant(env);
 if(!Number.isSafeInteger(after)||after<0)throw new Response("Invalid cursor",{status:400});
 return (await env.DB.prepare("SELECT c.id,c.client_code,c.name,old.id AS source,old.name AS source_name "+eligible+" AND c.id>? ORDER BY c.id LIMIT 50").bind(target,after).all<{id:number;client_code:string;name:string;source:number|null;source_name:string|null}>()).results;
}

export async function moveCustomers(env:AuthEnv,actor:StaffSession,target:number,rows:{id:number;source:number|null}[]){
 if(!await canManageFeatures(env,actor))throw new Response("Main ISP administrator required",{status:403});
 const tenant=await installationTenant(env),db=env.DB;
 if(!Array.isArray(rows)||!rows.length||rows.length>25||rows.some(r=>!r||!Number.isSafeInteger(r.id)||r.id<=0||(r.source!==null&&(!Number.isSafeInteger(r.source)||r.source<=0)))||new Set(rows.map(r=>r.id)).size!==rows.length)throw new Response("Select 1 to 25 customers",{status:400});
 const statements=[];
 for(const row of rows){
  const token=crypto.randomUUID();
  // The insert captures the source and desired profile before changing either assignment.
  statements.push(db.prepare(`INSERT INTO router_reprovision_moves(move_id,tenant_id,customer_id,source_id,target_id,profile,actor_id)
    SELECT ?,?,c.id,old.id,target.id,coalesce(nullif(trim(c.mikrotik_profile),''),trim(p.mikrotik_profile_name)),? `+eligible+" AND c.id=? AND old.id IS ?").bind(token,tenant,actor.staffId,target,row.id,row.source));
  statements.push(db.prepare("UPDATE customers SET mikrotik_router_id=?,mikrotik_profile=(SELECT profile FROM router_reprovision_moves WHERE move_id=?) WHERE id=? AND EXISTS(SELECT 1 FROM router_reprovision_moves WHERE move_id=?)").bind(target,token,row.id,token));
  statements.push(prepareMikrotikAgentCommand(db,target,row.id,false,true));
  statements.push(db.prepare("UPDATE customer_network_devices SET router_id=? WHERE customer_id=? AND router_id=? AND status<>'retired' AND EXISTS(SELECT 1 FROM router_reprovision_moves WHERE move_id=?)").bind(target,row.id,row.source,token));
 }
 const result=await db.batch(statements);
 return result.filter((r,i)=>i%4===0&&r.meta.changes===1).length;
}
