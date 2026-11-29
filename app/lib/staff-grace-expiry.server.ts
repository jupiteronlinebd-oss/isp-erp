import {requestConnection,linkedCustomerRouter} from "./customer-connection.server";
import {installationTenant} from "./installation-identity.server";
import type {AuthEnv} from "./auth.server";
import {remainingBalance} from "./daily-billing-preflight";

const eligible=`SELECT 1 FROM staff_grace_deadlines d JOIN staff_grace_grants g ON g.id=d.grant_id
  AND g.tenant_id=d.tenant_id AND g.customer_id=d.customer_id
  JOIN customers c ON c.id=d.customer_id JOIN settings s ON s.key='billing.customer_grace_until.'||c.id AND s.value=g.stored_value
  LEFT JOIN customer_connection_control q ON q.customer_id=c.id
  WHERE d.tenant_id=? AND d.grant_id=? AND d.ends_ms<=?
  AND coalesce(q.version,0)=g.connection_version AND q.requested_by_staff_id IS NULL
  AND coalesce(q.desired_state,'on')='on' AND c.archived_at IS NULL AND coalesce(c.is_vip,0)=0
  AND lower(c.status)='active' AND lower(c.billing_status)='active' AND lower(c.protocol_type)='pppoe'
  AND length(trim(c.username))>0 AND NOT EXISTS (SELECT 1 FROM customers other WHERE other.id<>c.id
    AND other.archived_at IS NULL AND lower(trim(other.username))=lower(trim(c.username)))
  AND NOT EXISTS(SELECT 1 FROM customer_mikrotik_service_desired m WHERE m.customer_id=c.id AND m.manual_override=1)
  AND NOT EXISTS(SELECT 1 FROM expired_portal_requests p WHERE p.tenant_id=d.tenant_id
    AND p.customer_id=c.id AND p.kind='grace' AND p.state='active' AND p.expires_at>?)
  AND EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND i.archived_at IS NULL
    AND i.status IN ('unpaid','partial','overdue') AND substr(i.due_date,1,10)<date('now','+6 hours')
    AND ${remainingBalance}>0) AND substr(c.expire_date,1,10)<date('now','+6 hours')`;

export async function expireStaffGrace(env:AuthEnv,now:number,agentCommand:(db:D1Database,router:number,customer:number,forcePassword:boolean,onlyAfterWrite:boolean)=>D1PreparedStatement){
  const tenant=await installationTenant(env),db=env.DB;
  const rows=await db.prepare(`SELECT d.grant_id,d.customer_id,g.connection_version FROM staff_grace_deadlines d
    JOIN staff_grace_grants g ON g.id=d.grant_id AND g.tenant_id=d.tenant_id AND g.customer_id=d.customer_id
    WHERE d.tenant_id=? AND d.ends_ms<=? ORDER BY d.ends_ms,d.grant_id LIMIT 60`).bind(tenant,now)
    .all<{grant_id:number;customer_id:number;connection_version:number}>();
  for(const {grant_id,customer_id,connection_version} of rows.results){
    const args=[tenant,grant_id,now,now];
    const remove="DELETE FROM staff_grace_deadlines WHERE tenant_id=? AND grant_id=?";
    // Delete only the observed grant. A new grant or payment can race this tick.
    if(!await db.prepare(eligible).bind(...args).first()){
      await db.prepare(remove+" AND NOT EXISTS("+eligible+")").bind(tenant,grant_id,...args).run();
      continue;
    }
    const mapping=await linkedCustomerRouter(db,customer_id);
    if(!mapping){
      // Move the next attempt behind other expired grants. Keep the original deadline in the audit.
      await db.prepare("UPDATE staff_grace_deadlines SET ends_ms=? WHERE tenant_id=? AND grant_id=?").bind(now+300000,tenant,grant_id).run();
      continue;
    }
    await requestConnection(db,customer_id,"off",null,connection_version,{condition:"EXISTS("+eligible+")",bindings:args,
      afterAccepted:version=>[
        db.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1
          ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind("billing.grace_disconnect_version."+customer_id,String(version)),
        db.prepare(remove+" AND changes()=1").bind(tenant,grant_id),
        agentCommand(db,mapping.router_id,customer_id,false,true)
      ]});
  }
}
