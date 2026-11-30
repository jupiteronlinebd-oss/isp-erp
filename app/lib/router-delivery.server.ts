import type {AuthEnv,StaffSession} from "./auth.server";
import {canManageFeatures} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
export async function deliveryPolicy(db:D1Database,id:number,ingest=false){
 try{return await db.prepare("SELECT s.mode,s.revision,s.released_command_id,s.router_id FROM router_delivery_settings s JOIN reseller_wallet_installation t ON t.tenant_id=s.tenant_id WHERE s.router_id="+(ingest?"(SELECT mikrotik_router_id FROM network_ingest_routers WHERE id=?)":"?")).bind(id).first<{router_id:number;mode:"auto"|"manual"|"strict";revision:number;released_command_id:number}>();}
 catch(e){if(String(e).includes("no such table: router_delivery_settings"))return null;throw e;}
}
export async function strictReady(db:D1Database,id:number){
 if((await deliveryPolicy(db,id))?.mode!=="strict")return true;
 return !!await db.prepare(`SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=? AND r.is_active=1 AND NOT EXISTS(SELECT 1 FROM router_maintenance_policies m WHERE m.router_id=r.id AND m.paused=1) AND
 (EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens a WHERE a.router_id=r.id AND a.is_active=1 AND julianday(a.last_seen_at) BETWEEN julianday('now','-45 seconds') AND julianday('now'))
 OR EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND enabled=1 AND health_status='connected' AND julianday(last_checked_at) BETWEEN julianday('now','-45 seconds') AND julianday('now')))`).bind(id).first();
}
export async function configureDelivery(env:AuthEnv,actor:StaffSession,id:number,mode:string,revision:number,release:boolean){
 if(!await canManageFeatures(env,actor))throw new Response("Main ISP administrator required",{status:403});
 const db=env.DB,tenant=await installationTenant(env);
 if(!["auto","manual","strict"].includes(mode)||!Number.isSafeInteger(revision)||revision<0||release&&mode!=="manual")throw new Response("Invalid delivery policy",{status:400});
 const write=revision===0?db.prepare("INSERT INTO router_delivery_settings(router_id,tenant_id,mode) VALUES(?,?,?) ON CONFLICT DO NOTHING").bind(id,tenant,mode):
 db.prepare("UPDATE router_delivery_settings SET mode=?,revision=revision+1 WHERE router_id=? AND tenant_id=? AND revision=?").bind(mode,id,tenant,revision);
 const rows=[db.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant),write,
 db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.delivery','network','router',?,? WHERE changes()=1").bind(actor.staffId,String(id),JSON.stringify({mode,release}))];
 // A release approves only the versions visible in one database transaction.
 if(release){
  const stamp=crypto.randomUUID();
  rows.push(db.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','manual-router-release',?,? WHERE changes()=1").bind(stamp,actor.staffId));
  const fence="EXISTS(SELECT 1 FROM system_logs WHERE category='manual-router-release' AND message=? AND staff_id=?)";
  rows.push(db.prepare("UPDATE router_delivery_settings SET released_command_id=coalesce((SELECT max(id) FROM mikrotik_agent_commands WHERE router_id=?),0) WHERE router_id=? AND "+fence).bind(id,id,stamp,actor.staffId),
   db.prepare("UPDATE router_rest_retries SET approved_revision=revision,next_try_ms=0 WHERE router_id=? AND "+fence).bind(id,stamp,actor.staffId),
   db.prepare("INSERT INTO router_manual_versions SELECT ?,c.id,q.version FROM customer_connection_control q JOIN customers c ON c.id=q.customer_id LEFT JOIN packages p ON p.id=c.package_id WHERE coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id)=? AND q.sync_state IN ('pending','failed') AND "+fence+" ON CONFLICT(router_id,customer_id) DO UPDATE SET version=excluded.version").bind(id,id,stamp,actor.staffId));
 }
 const [,r]=await db.batch(rows);if(!r.meta.changes)throw new Response("Policy changed. Reload.",{status:409});
}
export async function rememberRest(db:D1Database,id:number,subject:{customerId:number;username:string;enabled:boolean;create:boolean}){
 const result=await db.prepare(`INSERT INTO router_rest_retries(router_id,customer_id,username,enabled,provision,control_version)
 SELECT ?,c.id,c.username,?,?,coalesce(q.version,0) FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 LEFT JOIN customer_connection_control q ON q.customer_id=c.id WHERE c.id=? AND c.archived_at IS NULL AND c.username=? AND coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id)=?
 ON CONFLICT(router_id,customer_id) DO UPDATE SET username=excluded.username,enabled=excluded.enabled,provision=max(router_rest_retries.provision,excluded.provision),control_version=excluded.control_version,revision=revision+1,next_try_ms=0`)
 .bind(id,Number(subject.enabled),Number(subject.create),subject.customerId,subject.username,id).run();
 return result.meta.changes===1;
}
