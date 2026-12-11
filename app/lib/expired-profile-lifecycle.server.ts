import {installationTenant} from './installation-identity.server';
import {customerGraceSql,validCalendarDate} from './customer-grace';
import {addUtcCalendarDays,dhakaCalendarDate} from './daily-billing-preflight';
import type {PaymentPolicyEnv} from './payment-tenant-policy.server';

export type ExpiredProfileEnv=PaymentPolicyEnv&{PPPOE_BILL_DUE_NOTICE_ENABLED?:string};
type Queue=(db:D1Database,routerId:number,customerId:number,forcePassword?:boolean,onlyAfterWrite?:boolean)=>D1PreparedStatement;
type SqlValue=string|number|null;
type Control={router_id:number;enabled:number;revision:number;profile_name:string;pool_name:string;updated_by_staff_id:number;updated_at_ms:number;
 queued_count:number;restricted_count:number;restoring_count:number;review_count:number};
type Lease={id:string;tenant_id:string;customer_id:number;router_id:number;username:string;control_version:number;normal_profile:string;
 policy_revision:number;restricted_profile:string;pool_name:string;status:'queued'|'restricted'|'restoring'|'restored'|'review';reason:string;
 apply_command_id:number|null;restore_command_id:number|null;delivery_command_id:number|null;delivery_profile:string|null;delivery_enabled:number|null;
 delivery_control_version:number|null;attempts:number;last_attempt_ms:number;checked_at_ms:number;created_at_ms:number;updated_at_ms:number};
type ContextRow=Record<string,any>&{id:number;router_id:number;username:string;control_version:number;normal_profile:string;
 policy_revision:number;restricted_profile:string;pool_name:string};
type Context=ContextRow&{enabled:number;eligible:number;policy_ready:number;_sql:string;_args:SqlValue[]};
export type ExpiredProfileAck={commandId:number;customerId:number;username:string;profile:string|null;profileSynced:boolean;enabled:boolean};
const missingSchema=(e:unknown)=>/no such table: (?:main\.)?(?:billing_expired_profile_controls|customer_expired_profile_leases)/i.test(String(e));
const validId=(v:number)=>Number.isSafeInteger(v)&&v>0;
const profileValue=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\x00-\x1f\x7f]/.test(v);
function reviewedNetwork(raw:string|null){
 try{const v=JSON.parse(raw||'null'),ip=(s:unknown)=>typeof s==='string'&&s.split('.').length===4&&s.split('.').every(n=>/^(0|[1-9]\d{0,2})$/.test(n)&&Number(n)<=255);
  const port=(s:unknown)=>typeof s==='string'&&/^\d{1,5}$/.test(s)&&Number(s)>0&&Number(s)<=65535&&Number(s)!==443;
  return !!v&&typeof v.list==='string'&&/^[a-z0-9_-]{1,64}$/i.test(v.list)&&ip(v.probe)&&ip(v.listener)&&port(v.incoming)&&port(v.port);
 }catch{return false;}
}

export async function expiredProfileLifecycleReady(db:D1Database):Promise<boolean>{
 try{return Number((await db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('billing_expired_profile_controls','customer_expired_profile_leases')").first<{n:number}>())?.n)===2;}
 catch(e){if(missingSchema(e))return false;throw e;}
}
export async function expiredProfileControls(db:D1Database,tenant:string):Promise<Control[]>{
 if(!await expiredProfileLifecycleReady(db))return [];
 return (await db.prepare(`SELECT c.*,
  (SELECT count(*) FROM customer_expired_profile_leases l WHERE l.tenant_id=c.tenant_id AND l.router_id=c.router_id AND l.status='queued') queued_count,
  (SELECT count(*) FROM customer_expired_profile_leases l WHERE l.tenant_id=c.tenant_id AND l.router_id=c.router_id AND l.status='restricted') restricted_count,
  (SELECT count(*) FROM customer_expired_profile_leases l WHERE l.tenant_id=c.tenant_id AND l.router_id=c.router_id AND l.status='restoring') restoring_count,
  (SELECT count(*) FROM customer_expired_profile_leases l WHERE l.tenant_id=c.tenant_id AND l.router_id=c.router_id AND l.status='review') review_count
  FROM billing_expired_profile_controls c WHERE c.tenant_id=? ORDER BY c.router_id`).bind(tenant).all<Control>()).results;
}

/** The route supplies current installation-wide authorization. This helper also
 * fences actor activation, exact reviewed policy and the configuration revision.
 * networkReviewed records the administrator's assertion, not a physical test. */
export async function saveExpiredProfileControl(env:ExpiredProfileEnv,input:{routerId:number;profileName:string;poolName:string;enabled:boolean;expectedRevision:number;actorStaffId:number;networkReviewed?:boolean;expectedNetworkGuideJson?:string},now=Date.now()):Promise<{ok:true;revision:number}|{ok:false;error:string;status:number}>{
 if(!await expiredProfileLifecycleReady(env.DB))return {ok:false,error:'Apply the reviewed expired-profile lifecycle migration first.',status:503};
 if(!validId(input.routerId)||!validId(input.actorStaffId)||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||typeof input.enabled!=='boolean'
  ||!profileValue(input.profileName)||!profileValue(input.poolName))return {ok:false,error:'Valid router, profile, pool and configuration revision required.',status:400};
 if(input.enabled&&!input.networkReviewed)return {ok:false,error:'Review and confirm the local landing and permitted payment network before enabling automation.',status:400};
 const tenant=await installationTenant(env),revision=input.expectedRevision+1;
 const network=input.enabled?(await env.DB.prepare('SELECT guide_json FROM expired_portal_network WHERE tenant_id=?').bind(tenant).first<{guide_json:string}>())?.guide_json??null:null;
 if(input.enabled&&network!==input.expectedNetworkGuideJson)return {ok:false,error:'The reviewed network guide changed; refresh and review the current saved values.',status:409};
 if(input.enabled&&!reviewedNetwork(network))return {ok:false,error:'Save and review the local HTTP landing network values before enabling automation.',status:409};
 const actor="EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=? AND s.is_active=1 AND s.role IN ('admin','super_admin') AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<?)";
 const supported=`EXISTS(SELECT 1 FROM billing_expired_access p JOIN erp_mikrotik_routers r ON r.id=p.router_id
  JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id
  JOIN mikrotik_ppp_profiles pp ON pp.router_id=r.id AND pp.profile_name=p.profile_name AND pp.remote_address=p.pool_name
  WHERE p.tenant_id=? AND p.router_id=? AND p.profile_name=? AND p.pool_name=? AND r.is_active=1 AND r.connection_mode='router_agent'
  AND t.is_active=1 AND t.last_seen_at>=datetime('now','-120 seconds')
  AND (t.agent_version GLOB '1.[0-9][0-9]*' AND CAST(substr(t.agent_version,3) AS INTEGER)>=24)
  AND NOT EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled<>1)
  AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)
  AND EXISTS(SELECT 1 FROM expired_portal_network n WHERE n.tenant_id=p.tenant_id AND n.guide_json=?))`;
 const args:SqlValue[]=[input.actorStaffId,now,...(input.enabled?[tenant,input.routerId,input.profileName,input.poolName,tenant,network]:[])];
 const guard=actor+(input.enabled?' AND '+supported:'');
 const receipt=crypto.randomUUID(),audit=JSON.stringify({event_id:receipt,tenant,enabled:input.enabled,revision,profile:input.profileName,pool:input.poolName,network_guide_json:network,network_reviewed:input.enabled&&input.networkReviewed===true,physical_test_performed:false});
 const change=input.expectedRevision===0
  ?env.DB.prepare(`INSERT INTO billing_expired_profile_controls(tenant_id,router_id,enabled,revision,profile_name,pool_name,network_guide_json,updated_by_staff_id,updated_at_ms,write_receipt_id)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${guard} AND NOT EXISTS(SELECT 1 FROM billing_expired_profile_controls WHERE tenant_id=? AND router_id=?)`)
    .bind(tenant,input.routerId,+input.enabled,revision,input.profileName,input.poolName,network,input.actorStaffId,now,receipt,...args,tenant,input.routerId)
  :env.DB.prepare(`UPDATE billing_expired_profile_controls SET enabled=?,revision=?,profile_name=?,pool_name=?,network_guide_json=?,updated_by_staff_id=?,updated_at_ms=?,write_receipt_id=?
    WHERE tenant_id=? AND router_id=? AND revision=? AND ${guard}`)
    .bind(+input.enabled,revision,input.profileName,input.poolName,network,input.actorStaffId,now,receipt,tenant,input.routerId,input.expectedRevision,...args);
 const out=await env.DB.batch([change,env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
  SELECT ?,'billing.expired-profile.control','billing','router',?,? WHERE changes()=1`)
  .bind(input.actorStaffId,String(input.routerId),audit),
  env.DB.prepare(`UPDATE billing_expired_profile_controls SET receipt_guard=CASE WHEN EXISTS(SELECT 1 FROM erp_audit_logs
   WHERE actor_staff_id=? AND action='billing.expired-profile.control' AND entity_type='router' AND entity_id=? AND after_json=?) THEN 1 ELSE 0 END
   WHERE tenant_id=? AND router_id=? AND write_receipt_id=?`).bind(input.actorStaffId,String(input.routerId),audit,tenant,input.routerId,receipt)]);
 return Number(out[0]?.meta?.changes)>0?{ok:true,revision}:{ok:false,error:'Configuration, actor, policy or Router Agent readiness changed; refresh before retrying.',status:409};
}

// Read current customer intent. The same exact read is repeated as a SQL CAS
// predicate at every transition/delivery; a preflight alone never authorizes IO.
async function contextFor(env:ExpiredProfileEnv,tenant:string,id:number,now:number):Promise<Context|null>{
 const raw=(await env.DB.prepare("SELECT value FROM settings WHERE key='auto_off_grace_days'").first<{value:string}>())?.value??null;
 const g=Number(raw),days=raw!==null&&Number.isSafeInteger(g)&&g>=0&&g<=90?g:0;
 const today=dhakaCalendarDate(new Date(now)),cutoff=addUtcCalendarDays(today,-days);
 const sql=`SELECT c.id,trim(coalesce(c.username,'')) username,c.archived_at,c.updated_at customer_updated_at,c.package_id,
  c.status,c.billing_status,c.protocol_type,c.expire_date,coalesce(c.is_vip,0) is_vip,${customerGraceSql} grace_until,
  (SELECT value FROM settings WHERE key='auto_off_grace_days') grace_raw,
  COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id) router_id,
  r.is_active router_active,r.connection_mode,r.branch_id,r.pop_id,
  coalesce(nullif(trim(c.mikrotik_profile),''),CASE WHEN p.mikrotik_router_id=r.id THEN nullif(trim(p.mikrotik_profile_name),'') END,'') normal_profile,
  coalesce(ctrl.version,0) control_version,ctrl.desired_state,ctrl.sync_state,ctrl.requested_pppoe_username control_username,ctrl.requested_by_staff_id control_actor,
  coalesce(old.manual_override,0) manual_override,old.desired_enabled legacy_enabled,old.requested_by_staff_id legacy_actor,
  cfg.enabled policy_enabled,cfg.revision policy_revision,cfg.profile_name restricted_profile,cfg.pool_name,cfg.network_guide_json,
  saved.profile_name saved_profile,saved.pool_name saved_pool,network.guide_json current_network,
  coalesce(pref.redirect_enabled,f.redirect_default) redirect_enabled,
  CASE WHEN t.is_active=1 AND t.last_seen_at>=datetime(f.now_ms/1000,'unixepoch','-120 seconds')
    AND t.agent_version GLOB '1.[0-9][0-9]*' AND CAST(substr(t.agent_version,3) AS INTEGER)>=24 THEN 1 ELSE 0 END agent_ready,
  CASE WHEN EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled<>1) THEN 1 ELSE 0 END route_disabled,
  CASE WHEN EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>f.tenant) THEN 1 ELSE 0 END foreign_router,
  CASE WHEN EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.router_id IS NOT NULL AND d.router_id<>r.id) THEN 1 ELSE 0 END device_conflict,
  (SELECT count(*) FROM customers duplicate WHERE duplicate.archived_at IS NULL AND lower(trim(duplicate.username))=lower(trim(c.username))) username_count,
  CASE WHEN EXISTS(SELECT 1 FROM mikrotik_ppp_profiles pp WHERE pp.router_id=r.id AND pp.profile_name=cfg.profile_name AND pp.remote_address=cfg.pool_name) THEN 1 ELSE 0 END restricted_ready,
  CASE WHEN EXISTS(SELECT 1 FROM mikrotik_ppp_profiles pp WHERE pp.router_id=r.id AND pp.profile_name=coalesce(nullif(trim(c.mikrotik_profile),''),CASE WHEN p.mikrotik_router_id=r.id THEN nullif(trim(p.mikrotik_profile_name),'') END,'')) THEN 1 ELSE 0 END normal_ready,
  CASE WHEN EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')
   AND substr(coalesce(i.due_date,''),1,10)<f.today AND i.amount>coalesce((SELECT sum(pay.amount+coalesce(pay.discount_amount,0))
    FROM payments pay WHERE pay.invoice_id=i.id AND pay.customer_id=i.customer_id AND pay.payment_status='completed'),0)) THEN 1 ELSE 0 END overdue,
  CASE WHEN EXISTS(SELECT 1 FROM expired_portal_requests q WHERE q.tenant_id=f.tenant AND q.customer_id=c.id AND q.kind='grace' AND q.state='active'
    AND q.expires_at>f.now_ms AND q.connection_version=ctrl.version AND ctrl.desired_state='on') THEN 1 ELSE 0 END portal_grace
  FROM (SELECT ? tenant,? today,? now_ms,? redirect_default) f JOIN customers c ON c.id=?
  LEFT JOIN packages p ON p.id=c.package_id LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id)
  LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id LEFT JOIN customer_mikrotik_service_desired old ON old.customer_id=c.id
  LEFT JOIN billing_expired_profile_controls cfg ON cfg.tenant_id=f.tenant AND cfg.router_id=r.id
  LEFT JOIN billing_expired_access saved ON saved.tenant_id=f.tenant AND saved.router_id=r.id
  LEFT JOIN expired_portal_network network ON network.tenant_id=f.tenant
  LEFT JOIN billing_portal_preferences pref ON pref.tenant_id=f.tenant
  LEFT JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id`;
 const args:SqlValue[]=[tenant,today,now,env.PPPOE_BILL_DUE_NOTICE_ENABLED==='false'?0:1,id];
 const row=await env.DB.prepare(sql).bind(...args).first<ContextRow>();
 if(!row||row.grace_raw!==raw)return null;
 const expiry=String(row.expire_date||'').slice(0,10),controlOk=!row.control_version||row.control_username===row.username;
 const enabled=controlOk&&row.control_version?row.desired_state==='on':row.legacy_enabled===null?String(row.status||'').toLowerCase()==='active':Number(row.legacy_enabled)===1;
 const identity=validId(Number(row.router_id))&&row.router_active===1&&row.connection_mode==='router_agent'&&row.archived_at===null
  &&String(row.protocol_type).toLowerCase().trim()==='pppoe'&&profileValue(row.username)&&row.username_count===1&&!row.device_conflict&&!row.foreign_router;
 const policyReady=row.policy_enabled===1&&row.redirect_enabled===1&&profileValue(row.restricted_profile)&&profileValue(row.pool_name)
  &&row.saved_profile===row.restricted_profile&&row.saved_pool===row.pool_name&&row.network_guide_json===row.current_network&&reviewedNetwork(row.current_network);
 // Initial restriction needs an acknowledged system ON. Unversioned legacy
 // accounts keep the existing Auto OFF path; this controller never creates ON.
 const eligible=identity&&policyReady&&enabled&&controlOk&&row.control_version>0&&!row.manual_override&&row.control_actor===null&&row.legacy_actor===null
  &&row.sync_state==='synced'&&String(row.status).toLowerCase().trim()==='active'&&String(row.billing_status).toLowerCase().trim()==='active'
  &&row.is_vip===0&&validCalendarDate(expiry)&&expiry>='2000-01-01'&&expiry<=cutoff&&String(row.grace_until||'')<today&&row.overdue===1&&!row.portal_grace;
 return {...row,eligible:+eligible,policy_ready:+policyReady,enabled:+enabled,_identity:identity,_sql:sql,_args:args};
}
const snapshotKeys=['id','username','archived_at','customer_updated_at','package_id','status','billing_status','protocol_type','expire_date','is_vip','grace_until','grace_raw','router_id','router_active','connection_mode','branch_id','pop_id','normal_profile','control_version','desired_state','sync_state','control_username','control_actor','manual_override','legacy_enabled','legacy_actor','policy_enabled','policy_revision','restricted_profile','pool_name','network_guide_json','saved_profile','saved_pool','current_network','redirect_enabled','agent_ready','route_disabled','foreign_router','device_conflict','username_count','restricted_ready','normal_ready','overdue','portal_grace'] as const;
function contextFence(c:Context){return {sql:`EXISTS(SELECT 1 FROM (${c._sql}) current WHERE ${snapshotKeys.map(k=>`current.${k} IS ?`).join(' AND ')})`,values:[...c._args,...snapshotKeys.map(k=>c[k]??null)] as SqlValue[]};}
async function openLease(db:D1Database,tenant:string,id:number){
 return db.prepare("SELECT * FROM customer_expired_profile_leases WHERE tenant_id=? AND customer_id=? AND status<>'restored'").bind(tenant,id).first<Lease>();
}
const leaseIdentity=(lease:Lease,c:Context)=>c._identity&&lease.router_id===c.router_id&&lease.username===c.username;
const samePolicy=(lease:Lease,c:Context)=>lease.policy_revision===c.policy_revision&&lease.restricted_profile===c.restricted_profile&&lease.pool_name===c.pool_name;
function targetFor(lease:Lease,c:Context):{status:Lease['status'];profile:string|null;reason:string}{
 if(!leaseIdentity(lease,c))return {status:'review',profile:null,reason:'Customer or router identity changed; review the original restricted connection.'};
 if(c.control_version===0)return {status:'review',profile:null,reason:'The versioned Internet control disappeared; review without synthesizing ON.'};
 if(c.control_username!==c.username||!['on','off'].includes(String(c.desired_state)))return {status:'review',profile:null,reason:'The current Internet intent has a different identity; review without using legacy ON.'};
 if(lease.status==='review')return {status:'review',profile:null,reason:lease.reason};
 const restrict=lease.status!=='restoring'&&c.eligible===1&&c.control_version===lease.control_version&&samePolicy(lease,c);
 if(restrict)return {status:lease.status,profile:c.restricted_ready===1?lease.restricted_profile:null,reason:c.restricted_ready===1?lease.reason:'The exact restricted profile/pool is unavailable; delivery is blocked.'};
 return {status:'restoring',profile:c.normal_ready===1&&profileValue(c.normal_profile)?c.normal_profile:null,
  reason:c.normal_ready===1?'Restoring current intent after payment, grace, policy or Internet control change.':'The current normal profile is unavailable; restoration is pending.'};
}
async function transition(db:D1Database,lease:Lease,c:Context,status:Lease['status'],reason:string,now:number){
 if(lease.status===status&&lease.reason===reason)return true;
 const f=contextFence(c),receipt=crypto.randomUUID(),body=JSON.stringify({event_id:receipt,lease_id:lease.id,status,reason,billing_changed:false});
 const out=await db.batch([
  db.prepare(`UPDATE customer_expired_profile_leases SET status=?,reason=?,attempts=CASE WHEN status<>? THEN 0 ELSE attempts END,
   last_attempt_ms=CASE WHEN status<>? THEN 0 ELSE last_attempt_ms END,
   delivery_command_id=CASE WHEN status<>? THEN NULL ELSE delivery_command_id END,checked_at_ms=?,updated_at_ms=?,write_receipt_id=?
   WHERE id=? AND status=? AND updated_at_ms=? AND ${f.sql}`).bind(status,reason,status,status,status,now,now,receipt,lease.id,lease.status,lease.updated_at_ms,...f.values),
  db.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT ?,'expired-profile.transition',? WHERE changes()=1").bind(lease.customer_id,body),
  db.prepare(`UPDATE customer_expired_profile_leases SET receipt_guard=CASE WHEN EXISTS(SELECT 1 FROM customer_audit_logs
   WHERE customer_id=? AND action='expired-profile.transition' AND changes_json=?) THEN 1 ELSE 0 END
   WHERE id=? AND write_receipt_id=?`).bind(lease.customer_id,body,lease.id,receipt)
 ]);
 if(!(Number(out[0]?.meta?.changes)>0))return false;
 if(lease.status!==status){lease.attempts=0;lease.last_attempt_ms=0;lease.delivery_command_id=null;}
 lease.status=status;lease.reason=reason;lease.updated_at_ms=now;return true;
}

async function queueLease(db:D1Database,lease:Lease,c:Context,queue:Queue,now:number){
 const f=contextFence(c),request=crypto.randomUUID(),column=lease.status==='restoring'?'restore_command_id':'apply_command_id';
 const audit=JSON.stringify({event_id:request,lease_id:lease.id,status:lease.status,billing_changed:false});
 const [write]=await db.batch([
  db.prepare(`UPDATE customer_expired_profile_leases SET queue_request_id=?,updated_at_ms=?,checked_at_ms=?
   WHERE id=? AND status=? AND updated_at_ms=? AND attempts<3 AND ${f.sql}
   AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status='claimed')`)
   .bind(request,now,now,lease.id,lease.status,lease.updated_at_ms,...f.values,lease.router_id,lease.customer_id),
  queue(db,lease.router_id,lease.customer_id,false,true),
  db.prepare(`UPDATE customer_expired_profile_leases SET ${column}=(SELECT id FROM mikrotik_agent_commands
   WHERE router_id=? AND customer_id=? AND operation='sync' AND status='pending' ORDER BY id LIMIT 1)
   WHERE id=? AND queue_request_id=?`).bind(lease.router_id,lease.customer_id,lease.id,request),
  db.prepare(`INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT customer_id,'expired-profile.queued',?
   FROM customer_expired_profile_leases WHERE id=? AND queue_request_id=? AND ${column} IS NOT NULL`).bind(audit,lease.id,request),
  db.prepare(`UPDATE customer_expired_profile_leases SET receipt_guard=CASE WHEN ${column} IS NOT NULL
   AND EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.id=${column} AND q.router_id=customer_expired_profile_leases.router_id
    AND q.customer_id=customer_expired_profile_leases.customer_id AND q.status='pending')
   AND EXISTS(SELECT 1 FROM customer_audit_logs a WHERE a.customer_id=customer_expired_profile_leases.customer_id AND a.action='expired-profile.queued' AND a.changes_json=?)
   THEN 1 ELSE 0 END WHERE id=? AND queue_request_id=?`).bind(audit,lease.id,request)
 ]);
 return Number(write?.meta?.changes)>0;
}

async function createLease(db:D1Database,tenant:string,c:Context,queue:Queue,now:number){
 if(!c.eligible||!c.restricted_ready||!c.normal_ready||!c.agent_ready||c.route_disabled||c.normal_profile===c.restricted_profile)return false;
 const id='EP-'+crypto.randomUUID(),f=contextFence(c);
 const audit=JSON.stringify({lease_id:id,router_id:c.router_id,profile:c.restricted_profile,pool:c.pool_name,policy_revision:c.policy_revision,billing_changed:false});
 const [write]=await db.batch([
  db.prepare(`INSERT INTO customer_expired_profile_leases(id,tenant_id,customer_id,router_id,username,control_version,normal_profile,policy_revision,restricted_profile,pool_name,created_at_ms,updated_at_ms,checked_at_ms)
   SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${f.sql}
   AND NOT EXISTS(SELECT 1 FROM customer_expired_profile_leases WHERE tenant_id=? AND customer_id=? AND status<>'restored')
   AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed'))`)
   .bind(id,tenant,c.id,c.router_id,c.username,c.control_version,c.normal_profile,c.policy_revision,c.restricted_profile,c.pool_name,now,now,now,...f.values,tenant,c.id,c.router_id,c.id),
  queue(db,c.router_id,c.id,false,true),
  db.prepare(`UPDATE customer_expired_profile_leases SET apply_command_id=(SELECT id FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND operation='sync' AND status='pending' ORDER BY id LIMIT 1) WHERE id=?`)
   .bind(c.router_id,c.id,id),
  db.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT customer_id,'expired-profile.created',? FROM customer_expired_profile_leases WHERE id=? AND apply_command_id IS NOT NULL").bind(audit,id),
  db.prepare(`UPDATE customer_expired_profile_leases SET receipt_guard=CASE WHEN apply_command_id IS NOT NULL
   AND EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.id=apply_command_id AND q.router_id=customer_expired_profile_leases.router_id AND q.customer_id=customer_expired_profile_leases.customer_id AND q.status='pending')
   AND EXISTS(SELECT 1 FROM customer_audit_logs a WHERE a.customer_id=customer_expired_profile_leases.customer_id AND a.action='expired-profile.created' AND a.changes_json=?)
   THEN 1 ELSE 0 END WHERE id=?`).bind(audit,id)
 ]);
 return Number(write?.meta?.changes)>0;
}

/** Bounded reconciliation uses the existing queue and never alters a switch,
 * billed package, payment or observed network state. Full payment is read here;
 * callback receipt and physical restoration remain separate events. */
export async function reconcileExpiredProfiles(env:ExpiredProfileEnv,queue:Queue,now=Date.now()){
 const result={enabled:false,checked:0,queued:0,restricted:0,restoring:0,review:0,skipped:0,errors:0};
 if(!await expiredProfileLifecycleReady(env.DB))return result;
 const tenant=await installationTenant(env),db=env.DB;
 result.enabled=!!await db.prepare('SELECT 1 FROM billing_expired_profile_controls WHERE tenant_id=? AND enabled=1 LIMIT 1').bind(tenant).first();
 const today=dhakaCalendarDate(new Date(now));
 // Priority is only scheduling. Every selected row still repeats the complete
 // current eligibility/CAS check. A paid client must not wait behind thousands
 // of unchanged restricted leases for the ordinary audit cursor to return.
 const leases=(await db.prepare(`SELECT l.* FROM customer_expired_profile_leases l
  LEFT JOIN customers c ON c.id=l.customer_id LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
  LEFT JOIN billing_expired_profile_controls cfg ON cfg.tenant_id=l.tenant_id AND cfg.router_id=l.router_id
  LEFT JOIN billing_expired_access policy ON policy.tenant_id=l.tenant_id AND policy.router_id=l.router_id
  LEFT JOIN expired_portal_network network ON network.tenant_id=l.tenant_id
  LEFT JOIN billing_portal_preferences pref ON pref.tenant_id=l.tenant_id
  WHERE l.tenant_id=? AND l.status NOT IN ('restored','review')
  ORDER BY CASE
   WHEN substr(c.expire_date,1,10)>=? OR NOT EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=l.customer_id
    AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND substr(i.due_date,1,10)<?
    AND i.amount>coalesce((SELECT sum(p.amount+coalesce(p.discount_amount,0)) FROM payments p
      WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'),0)) THEN 0
   WHEN c.id IS NULL OR c.archived_at IS NOT NULL OR coalesce(c.is_vip,0)=1 OR coalesce(${customerGraceSql},'')>=?
    OR coalesce(ctrl.version,0)<>l.control_version OR ctrl.requested_pppoe_username IS NOT l.username OR trim(c.username)<>l.username
    OR EXISTS(SELECT 1 FROM expired_portal_requests g WHERE g.tenant_id=l.tenant_id AND g.customer_id=l.customer_id AND g.kind='grace'
      AND g.state='active' AND g.expires_at>? AND g.connection_version=ctrl.version AND ctrl.desired_state='on') THEN 0
   WHEN l.status='restoring' THEN 0
   WHEN coalesce(cfg.enabled,0)<>1 OR cfg.revision<>l.policy_revision OR cfg.profile_name IS NOT policy.profile_name OR cfg.pool_name IS NOT policy.pool_name
    OR cfg.network_guide_json IS NOT network.guide_json OR coalesce(pref.redirect_enabled,?)<>1 THEN 0
   ELSE 1 END,l.checked_at_ms,l.id LIMIT 50`).bind(tenant,today,today,today,now,env.PPPOE_BILL_DUE_NOTICE_ENABLED==='false'?0:1).all<Lease>()).results;
 for(const lease of leases){
  result.checked++;
  try{
   const c=await contextFor(env,tenant,lease.customer_id,now);if(!c){result.skipped++;continue;}
   const target=targetFor(lease,c);
   if(!await transition(db,lease,c,target.status,target.reason,now)){result.skipped++;continue;}
   await db.prepare('UPDATE customer_expired_profile_leases SET checked_at_ms=? WHERE id=?').bind(now,lease.id).run();
   if(lease.status==='review'){result.review++;continue;}
   if(lease.status==='restricted'){result.restricted++;continue;}
   if(lease.status==='restoring')result.restoring++;
   if(!target.profile||!c.agent_ready||c.route_disabled||lease.attempts>=3){result.skipped++;continue;}
   const commandId=lease.delivery_command_id??(lease.status==='restoring'?lease.restore_command_id:lease.apply_command_id);
   const current=commandId?await db.prepare('SELECT status FROM mikrotik_agent_commands WHERE id=? AND router_id=? AND customer_id=?').bind(commandId,lease.router_id,lease.customer_id).first<{status:string}>():null;
   if(current&&['pending','claimed'].includes(current.status)||lease.last_attempt_ms&&now-lease.last_attempt_ms<300000){result.skipped++;continue;}
   if(await queueLease(db,lease,c,queue,now))result.queued++;else result.skipped++;
  }catch{result.errors++;}
 }
 if(!result.enabled)return result;
 // Fair per-router cursor advances even past ineligible accounts. A first page
 // of VIP/manual accounts must not starve eligible customers later in the list.
 const controls=(await db.prepare(`SELECT router_id,revision,scan_after_customer_id FROM billing_expired_profile_controls
  WHERE tenant_id=? AND enabled=1 ORDER BY scan_checked_at_ms,router_id LIMIT 5`).bind(tenant).all<{router_id:number;revision:number;scan_after_customer_id:number}>()).results;
 for(const cfg of controls){
  const candidates=(await db.prepare(`SELECT c.id FROM customers c LEFT JOIN packages p ON p.id=c.package_id
   WHERE coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id)=? AND c.id>? AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe'
   AND NOT EXISTS(SELECT 1 FROM customer_expired_profile_leases l WHERE l.tenant_id=? AND l.customer_id=c.id AND l.status<>'restored')
   AND substr(c.expire_date,1,10)<=date(?/1000,'unixepoch','+6 hours') ORDER BY c.id LIMIT 20`)
   .bind(cfg.router_id,cfg.scan_after_customer_id,tenant,now).all<{id:number}>()).results;
  for(const candidate of candidates){result.checked++;try{const c=await contextFor(env,tenant,candidate.id,now);
   if(c&&await createLease(db,tenant,c,queue,now))result.queued++;else result.skipped++;
  }catch{result.errors++;}}
  await db.prepare(`UPDATE billing_expired_profile_controls SET scan_after_customer_id=?,scan_checked_at_ms=?
   WHERE tenant_id=? AND router_id=? AND enabled=1 AND revision=? AND scan_after_customer_id=?`)
   .bind(candidates.at(-1)?.id??0,now,tenant,cfg.router_id,cfg.revision,cfg.scan_after_customer_id).run();
 }
 return result;
}

/** Compatibility facade result: handled=false preserves the existing Turbo
 * Boost path. A billing restriction takes priority over a temporary boost;
 * neither feature changes the permanent customer profile. */
export async function expiredProfileDelivery(env:ExpiredProfileEnv,customer:any,routerId:number,commandId:number|null,canonicalProfile:string,now=Date.now()):Promise<{handled:boolean;profile:string|null}>{
 if(!await expiredProfileLifecycleReady(env.DB))return {handled:false,profile:canonicalProfile};
 const tenant=await installationTenant(env),lease=await openLease(env.DB,tenant,Number(customer.id));
 if(!lease)return {handled:false,profile:canonicalProfile};
 const c=await contextFor(env,tenant,lease.customer_id,now);
 if(!c)return {handled:true,profile:null};
 // The frozen caller's customer/control snapshot must still be current. Do not
 // use a fresh profile with its stale username/enabled/version payload.
 const version=Number(customer.control_version??0),username=String(customer.username||'').trim();
 const state=customer.control_desired_state??customer.desired_state;
 if(username!==c.username||version!==c.control_version||(version>0&&(state!==c.desired_state||String(customer.control_username||'').trim()!==c.control_username)))return {handled:true,profile:null};
 if(version===0){const callerEnabled=customer.desired_enabled==null?String(customer.status||'').toLowerCase()==='active':Number(customer.desired_enabled)===1;
  if(+callerEnabled!==c.enabled||Number(customer.manual_override||0)!==Number(c.manual_override))return {handled:true,profile:null};}
 const currentManual=version>0&&c.control_actor!==null&&c.control_username===c.username&&c._identity&&!c.route_disabled&&routerId===c.router_id&&['on','off'].includes(String(c.desired_state));
 if(routerId!==lease.router_id||!leaseIdentity(lease,c)){
  if(currentManual){if(!await transition(env.DB,lease,c,'review','Identity changed; preserve the explicit current staff command and review the original connection.',now))return {handled:true,profile:null};return manualDelivery(env.DB,lease,c,routerId,commandId,canonicalProfile,now);}
  return {handled:true,profile:null};
 }
 const target=targetFor(lease,c);
 if(!await transition(env.DB,lease,c,target.status,target.reason,now))return {handled:true,profile:null};
 // Billing automation must not suppress an independently authorized exact staff
 // OFF (or a new explicit identity-bound staff intent). Missing profile fallback
 // is left to the canonical handler, with no invented restoration receipt.
 if(currentManual&&(target.status==='review'||!target.profile||lease.attempts>=3||!c.agent_ready))return manualDelivery(env.DB,lease,c,routerId,commandId,canonicalProfile,now);
 if(target.status==='review'||!target.profile||!c.agent_ready||c.route_disabled)return {handled:true,profile:null};
 if(commandId===null)return {handled:true,profile:target.profile};
 if(!validId(commandId))return {handled:true,profile:null};
 const f=contextFence(c),receipt=crypto.randomUUID(),audit=JSON.stringify({event_id:receipt,lease_id:lease.id,command_id:commandId,profile:target.profile,enabled:!!c.enabled,status:lease.status});
 const column=lease.status==='restoring'?'restore_command_id':'apply_command_id';
 const [write]=await env.DB.batch([
  env.DB.prepare(`UPDATE customer_expired_profile_leases SET ${column}=?,delivery_command_id=?,delivery_profile=?,delivery_enabled=?,delivery_control_version=?,
   attempts=attempts+CASE WHEN delivery_command_id IS ? THEN 0 ELSE 1 END,last_attempt_ms=?,updated_at_ms=?,write_receipt_id=?
   WHERE id=? AND status=? AND updated_at_ms=? AND (attempts<3 OR delivery_command_id IS ?) AND ${f.sql}
   AND EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.id=? AND q.customer_id=? AND q.router_id=? AND q.operation='sync' AND q.status='claimed')`)
   .bind(commandId,commandId,target.profile,c.enabled,c.control_version,commandId,now,now,receipt,lease.id,lease.status,lease.updated_at_ms,commandId,...f.values,commandId,c.id,routerId),
  env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT ?,'expired-profile.delivered',? WHERE changes()=1").bind(c.id,audit),
  env.DB.prepare(`UPDATE customer_expired_profile_leases SET receipt_guard=CASE WHEN EXISTS(SELECT 1 FROM customer_audit_logs
   WHERE customer_id=? AND action='expired-profile.delivered' AND changes_json=?) THEN 1 ELSE 0 END
   WHERE id=? AND write_receipt_id=?`).bind(c.id,audit,lease.id,receipt)
 ]);
 return {handled:true,profile:Number(write?.meta?.changes)>0?target.profile:null};
}

// Review history cannot block an independently authorized current staff command.
// Fence its exact identity/version without claiming the old profile was restored.
async function manualDelivery(db:D1Database,lease:Lease,c:Context,routerId:number,commandId:number|null,profile:string,now:number){
 const f=contextFence(c);
 const [write]=await db.batch([db.prepare(`UPDATE customer_expired_profile_leases SET checked_at_ms=? WHERE id=? AND ${f.sql}
  AND (? IS NULL OR EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.id=? AND q.customer_id=? AND q.router_id=? AND q.operation='sync' AND q.status='claimed'))`)
  .bind(now,lease.id,...f.values,commandId,commandId,c.id,routerId)]);
 return {handled:true,profile:Number(write?.meta?.changes)>0?profile:null};
}

/** Called by the existing post-authentication ACK hook. Matching actual
 * canonical state is mandatory; a direct helper call cannot invent an ACK. */
export async function acknowledgeExpiredProfile(env:ExpiredProfileEnv,routerId:number,result:ExpiredProfileAck,now=Date.now()){
 if(!result.profileSynced||!profileValue(result.profile)||!await expiredProfileLifecycleReady(env.DB))return;
 const tenant=await installationTenant(env),lease=await openLease(env.DB,tenant,result.customerId);
 if(!lease||lease.router_id!==routerId||lease.username!==result.username||lease.delivery_command_id!==result.commandId
  ||lease.delivery_profile!==result.profile||lease.delivery_enabled!==+result.enabled||!['queued','restoring'].includes(lease.status))return;
 const c=await contextFor(env,tenant,lease.customer_id,now);if(!c||!leaseIdentity(lease,c)||c.control_version!==lease.delivery_control_version)return;
 const target=targetFor(lease,c);
 if(target.profile!==result.profile||target.status!==lease.status||+result.enabled!==c.enabled)return;
 const status=lease.status==='restoring'?'restored':'restricted',f=contextFence(c);
 const receipt=crypto.randomUUID(),audit=JSON.stringify({event_id:receipt,lease_id:lease.id,command_id:result.commandId,status,profile:result.profile,enabled:result.enabled,billing_changed:false});
 await env.DB.batch([
  env.DB.prepare(`UPDATE customer_expired_profile_leases SET status=?,reason=?,updated_at_ms=?,write_receipt_id=? WHERE id=? AND status=? AND delivery_command_id=? AND delivery_profile=?
   AND ${f.sql} AND EXISTS(SELECT 1 FROM mikrotik_agent_commands q JOIN customer_mikrotik_agent_state observed ON observed.customer_id=q.customer_id
    WHERE q.id=? AND q.router_id=? AND q.customer_id=? AND q.status='completed' AND observed.last_command_id=q.id
    AND observed.router_id=q.router_id AND observed.profile_name=? AND observed.service_enabled=?)`)
   .bind(status,status==='restored'?'Router confirmed the current normal profile.':'Router confirmed the restricted profile.',now,receipt,lease.id,lease.status,result.commandId,result.profile,...f.values,result.commandId,routerId,result.customerId,result.profile,+result.enabled),
  env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT ?,'expired-profile.confirmed',? WHERE changes()=1").bind(result.customerId,audit),
  env.DB.prepare(`UPDATE customer_expired_profile_leases SET receipt_guard=CASE WHEN EXISTS(SELECT 1 FROM customer_audit_logs
   WHERE customer_id=? AND action='expired-profile.confirmed' AND changes_json=?) THEN 1 ELSE 0 END
   WHERE id=? AND write_receipt_id=?`).bind(result.customerId,audit,lease.id,receipt)
 ]);
}
