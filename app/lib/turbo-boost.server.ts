import {currentStaffPermissions,digestHex,type StaffSession} from './auth.server';
import {STAFF_CUSTOMER_SCOPE_SQL} from './customer-branch-scope.server';
import {canSchedule,schedulerCustomer,schedulerEligibility,schedulerPackages,schedulerSnapshotKey,schedulerSourceAccess} from './customer-scheduler.server';
import {featureEnabled} from './enterprise-controls.server';
import {installationTenant} from './installation-identity.server';
import type {PaymentPolicyEnv} from './payment-tenant-policy.server';
import {expiredProfileDelivery,acknowledgeExpiredProfile} from './expired-profile-lifecycle.server';

type Queue=(db:D1Database,routerId:number,customerId:number,forcePassword?:boolean,onlyAfterWrite?:boolean)=>D1PreparedStatement;
export type BoostLease={id:string;tenant_id:string;customer_id:number;router_id:number;actor_staff_id:number;authorized_at_ms:number;
 username:string;package_id:number|null;baseline_profile:string;boost_profile:string;control_version:number;expires_at_ms:number;
 status:'queued'|'active'|'restoring'|'restored';reason:string;request_fingerprint:string;rate_fingerprint:string;restore_attempts:number;restore_last_attempt_ms:number;boost_command_id:number|null;restore_command_id:number|null};
const noStore={'Cache-Control':'private, no-store'};
function fail(message:string,status=400):never{throw new Response(message,{status,headers:noStore});}
const profileOf=(c:any)=>{
 const explicit=String(c.mikrotik_profile||'').trim();if(explicit)return explicit;
 if(c.package_router_id!=null&&Number(c.package_router_id)!==Number(c.router_id??c.mikrotik_router_id))return '';
 return String(c.package_profile||c.mikrotik_profile_name||'').trim();
};
/** PPP AAA rx/tx base limits in bits/s; unknown/unlimited limits are not a verified boost.
 * https://help.mikrotik.com/docs/spaces/ROS/pages/132350049/PPP+AAA */
export function turboFasterRate(baseline:unknown,target:unknown){
 const parse=(value:unknown)=>{
  const pair=String(value||'').trim().split(/\s+/)[0].split('/');if(pair.length>2)return null;
  const numbers=pair.map(part=>{const m=/^(\d+(?:\.\d+)?)([kM]?)$/.exec(part);return m?Number(m[1])*(m[2]==='M'?1000000:m[2]==='k'?1000:1):NaN;});
  if(numbers.length===1)numbers.push(numbers[0]);return numbers.every(n=>Number.isFinite(n)&&n>0)?numbers:null;
 };
 const a=parse(baseline),b=parse(target);return !!a&&!!b&&b[0]>=a[0]&&b[1]>=a[1]&&(b[0]>a[0]||b[1]>a[1]);
}
export async function turboRateFingerprint(baseline:string,target:string,rates:Map<string,string>){
 const rate=(name:string)=>String(rates.get(name)||'').trim().replace(/\s+/g,' ');
 return digestHex(JSON.stringify([baseline,rate(baseline),target,rate(target)]));
}
async function boostRates(db:D1Database,routerId:number){
 return new Map((await db.prepare('SELECT profile_name,rate_limit FROM mikrotik_ppp_profiles WHERE router_id=?').bind(routerId).all<{profile_name:string;rate_limit:string}>()).results.map(r=>[r.profile_name,r.rate_limit]));
}
const missingSchema=(e:unknown)=>/no such table: (?:main\.)?customer_turbo_boosts/i.test(String(e));
export async function turboReady(db:D1Database){
 return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_turbo_boosts'").first();
}
export async function turboHead(db:D1Database,actor:StaffSession){
 return ['admin','super_admin'].includes(actor.role)&&!await db.prepare('SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT staff_id FROM staff_branch_scopes WHERE staff_id=? LIMIT 1').bind(actor.staffId,actor.staffId).first();
}
async function inScope(db:D1Database,actor:StaffSession,customerId:number){
 return !!await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})`)
  .bind(customerId,await turboHead(db,actor)?1:0,actor.staffId).first();
}
export async function turboLimit(db:D1Database){
 const row=await db.prepare("SELECT value FROM settings WHERE key='turbo_boost.max_minutes'").first<{value:string}>();
 const value=Number(row?.value);return Number.isSafeInteger(value)&&value>=15&&value<=1440?value:60;
}
export async function turboAccess(env:PaymentPolicyEnv,actor:StaffSession){
 const tenant=await installationTenant(env);
 if(!await featureEnabled(env,'night_boost'))fail('Not found',404);
 if(!canSchedule(actor))fail('Customer and MikroTik permissions required',403);
 if(!(await schedulerSourceAccess(env.DB,actor,'package')).allowed)fail('Customer package field or action access is unavailable',403);
 return tenant;
}
export async function turboView(env:PaymentPolicyEnv,actor:StaffSession,customerId:number|null){
 const tenant=await turboAccess(env,actor),head=await turboHead(env.DB,actor),limit=await turboLimit(env.DB);
 const ready=await turboReady(env.DB);
 if(customerId&&!await inScope(env.DB,actor,customerId))fail('Customer unavailable in your Branch/POP',404);
 const customer=customerId?await schedulerCustomer(env.DB,actor,customerId):null;
 let eligibility=customer?schedulerEligibility(customer,'package'):null;
 if(customer&&customer.desired_state!=='on')eligibility='Verify Internet ON before requesting a temporary speed boost.';
 if(customer&&(!profileOf(customer)||String(customer.status).toLowerCase()!=='active'||String(customer.billing_status).toLowerCase()!=='active'))eligibility='An active billing account and a verified current profile are required.';
 const rates=customer&&!eligibility?await boostRates(env.DB,Number(customer.router_id)):new Map<string,string>();
 const packages=customer&&!eligibility?(await schedulerPackages(env.DB,Number(customer.router_id))).filter(p=>turboFasterRate(rates.get(profileOf(customer)),rates.get(p.mikrotik_profile_name))):[];
 if(customer&&!eligibility&&!packages.length)eligibility='Sync a profile with a known higher base rate on this router. Unknown or unlimited rates cannot be offered as a verified boost.';
 const rows=ready?(await env.DB.prepare(`SELECT b.*,c.name AS customer_name,q.status AS restore_command_status,q.last_error AS restore_error
  FROM customer_turbo_boosts b JOIN customers c ON c.id=b.customer_id
  LEFT JOIN mikrotik_agent_commands q ON q.id=b.restore_command_id
  WHERE b.tenant_id=? AND (? IS NULL OR b.customer_id=?) AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})
  ORDER BY b.created_at DESC,b.id DESC LIMIT 100`).bind(tenant,customerId,customerId,head?1:0,actor.staffId).all()).results:[];
 return {ready,limit,head,rows,eligibility,packages,requestId:'TB-'+crypto.randomUUID(),
  snapshotKey:customer?await schedulerSnapshotKey(customer):'',customer:customer?{id:customer.id,name:customer.name,username:customer.username,
   package_name:customer.package_name,monthly_bill:customer.monthly_bill,profile:profileOf(customer)}:null};
}

/** Profile selection is a lease; ordinary customer/billing records remain authoritative. */
export function turboInvalidReason(lease:BoostLease,customer:any,enabled:boolean,now=Date.now()):string|null{
 if(!enabled)return 'Turbo Boost was switched off';
 if(now>=Number(lease.expires_at_ms))return 'The boost period ended';
 if(!customer||customer.archived_at)return 'Customer is unavailable; review restoration';
 if(Number(customer.router_id??customer.mikrotik_router_id)!==Number(lease.router_id)||String(customer.username||'').trim()!==lease.username)
  return 'Customer router or PPPoE identity changed; review restoration';
 if((customer.package_id??null)!==lease.package_id||profileOf(customer)!==lease.baseline_profile)return 'Customer package or profile changed';
 if(Number(customer.control_version)!==Number(lease.control_version)||String(customer.control_username||'').trim()!==lease.username
  ||(customer.control_desired_state??customer.desired_state)!=='on')return 'Internet control changed';
 if(String(customer.status||'').toLowerCase()!=='active'||String(customer.billing_status||'').toLowerCase()!=='active')return 'Customer billing status changed';
 return null;
}
async function leaseActorAllowed(env:PaymentPolicyEnv,lease:BoostLease){
 const row=await env.DB.prepare(`SELECT st.id,st.name,st.email,st.role FROM staff st LEFT JOIN hrm_staff_account_controls a ON a.staff_id=st.id
  WHERE st.id=? AND st.is_active=1 AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<?`)
  .bind(lease.actor_staff_id,lease.authorized_at_ms).first<{id:number;name:string;email:string;role:string}>();
 if(!row)return false;
 const actor={staffId:row.id,name:row.name,email:row.email,role:row.role,permissions:await currentStaffPermissions(env.DB,row.id,row.role)};
 return canSchedule(actor)&&await inScope(env.DB,actor,lease.customer_id)&&(await schedulerSourceAccess(env.DB,actor,'package')).allowed;
}
async function currentCustomer(db:D1Database,id:number){
 return db.prepare(`SELECT c.id,c.username,c.package_id,c.status,c.billing_status,c.archived_at,c.mikrotik_profile,
  COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id) AS router_id,
  CASE WHEN p.mikrotik_router_id=COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id) THEN p.mikrotik_profile_name ELSE '' END AS package_profile,
  ctrl.version AS control_version,ctrl.desired_state,ctrl.requested_pppoe_username AS control_username
  FROM customers c LEFT JOIN packages p ON p.id=c.package_id LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id WHERE c.id=?`)
  .bind(id).first<any>();
}
async function openLease(env:PaymentPolicyEnv,customerId:number){
 try{return await env.DB.prepare("SELECT * FROM customer_turbo_boosts WHERE tenant_id=? AND customer_id=? AND status<>'restored'")
  .bind(await installationTenant(env),customerId).first<BoostLease>();}catch(e){if(missingSchema(e))return null;throw e;}
}
async function restoreLease(db:D1Database,lease:BoostLease,reason:string){
 await db.batch([
  db.prepare("UPDATE customer_turbo_boosts SET status='restoring',reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('queued','active')").bind(reason,lease.id),
  db.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT ?,'turbo-boost-restoration',? WHERE changes()=1")
   .bind(lease.customer_id,JSON.stringify({boost_id:lease.id,reason,billing_changed:false}))
 ]);
 lease.status='restoring';
}

export async function createTurboBoost(env:PaymentPolicyEnv,actor:StaffSession,input:{id:string;customerId:number;packageId:number;minutes:number;snapshot:string},queue:Queue){
 const tenant=await turboAccess(env,actor),now=Date.now();
 if(!await turboReady(env.DB))fail('The reviewed Turbo Boost database update is required',503);
 if(!/^TB-[0-9a-f-]{36}$/.test(input.id)||!Number.isSafeInteger(input.minutes)||input.minutes<5||input.minutes>await turboLimit(env.DB))fail('Choose a valid duration within the ISP limit');
 if(!await inScope(env.DB,actor,input.customerId))fail('Customer unavailable in your Branch/POP',404);
 const fingerprint=await digestHex(JSON.stringify([input.customerId,input.packageId,input.minutes,input.snapshot]));
 const existing=await env.DB.prepare('SELECT * FROM customer_turbo_boosts WHERE id=?').bind(input.id).first<BoostLease>();
 if(existing){if(existing.tenant_id===tenant&&existing.customer_id===input.customerId&&existing.actor_staff_id===actor.staffId&&existing.request_fingerprint===fingerprint)return;fail('Request reference already exists',409);}
 const customer=await schedulerCustomer(env.DB,actor,input.customerId);
 if(!customer)fail('Customer unavailable',404);
 if((await expiredProfileDelivery(env,customer,Number(customer.router_id),null,profileOf(customer),now)).handled)
  fail('Finish the billing profile restriction or restoration before requesting a temporary boost.',409);
 const eligibility=schedulerEligibility(customer,'package');if(eligibility)fail(eligibility,409);
 if(customer.desired_state!=='on'||String(customer.status).toLowerCase()!=='active'||String(customer.billing_status).toLowerCase()!=='active')fail('An active client with verified Internet ON is required',409);
 if(await schedulerSnapshotKey(customer)!==input.snapshot)fail('Customer details changed. Reload before requesting the boost',409);
 const target=(await schedulerPackages(env.DB,Number(customer.router_id))).find(p=>Number(p.id)===input.packageId);
 const baseline=profileOf(customer);if(!target||!baseline||target.mikrotik_profile_name===baseline)fail('Select a different verified profile from this router');
 const rates=await boostRates(env.DB,Number(customer.router_id));
 if(!turboFasterRate(rates.get(baseline),rates.get(target.mikrotik_profile_name)))fail('Select a profile with a verified higher base rate and no slower direction');
 const rateFingerprint=await turboRateFingerprint(baseline,target.mikrotik_profile_name,rates);
 const head=await turboHead(env.DB,actor),expires=now+input.minutes*60000;
 const statements=[env.DB.prepare(`INSERT INTO customer_turbo_boosts(id,tenant_id,customer_id,router_id,actor_staff_id,authorized_at_ms,username,package_id,baseline_profile,boost_profile,control_version,expires_at_ms,request_fingerprint,rate_fingerprint)
  SELECT ?,?,c.id,?,?,?,trim(c.username),c.package_id,?,?,?,?,?,? FROM customers c
  LEFT JOIN packages p ON p.id=c.package_id JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
  WHERE c.id=? AND c.archived_at IS NULL AND c.updated_at IS ? AND c.package_id IS ?
  AND COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id)=? AND trim(c.username)=?
  AND COALESCE(NULLIF(trim(c.mikrotik_profile),''),p.mikrotik_profile_name)=?
  AND ctrl.version=? AND ctrl.desired_state='on' AND ctrl.sync_state='synced' AND ctrl.requested_pppoe_username=trim(c.username)
  AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})
  AND EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=? AND s.is_active=1 AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<?)
  AND EXISTS(SELECT 1 FROM packages target JOIN mikrotik_ppp_profiles pp ON pp.router_id=target.mikrotik_router_id AND pp.profile_name=target.mikrotik_profile_name WHERE target.id=? AND target.is_active=1 AND target.mikrotik_router_id=? AND target.mikrotik_profile_name=? AND pp.rate_limit IS ?)
  AND EXISTS(SELECT 1 FROM mikrotik_ppp_profiles base WHERE base.router_id=? AND base.profile_name=? AND base.rate_limit IS ?)` )
  .bind(input.id,tenant,customer.router_id,actor.staffId,now,baseline,target.mikrotik_profile_name,customer.control_version,expires,fingerprint,rateFingerprint,
   customer.id,customer.updated_at,customer.package_id,customer.router_id,String(customer.username).trim(),baseline,customer.control_version,
   head?1:0,actor.staffId,actor.staffId,now,target.id,customer.router_id,target.mikrotik_profile_name,rates.get(target.mikrotik_profile_name)??null,customer.router_id,baseline,rates.get(baseline)??null),
  queue(env.DB,Number(customer.router_id),customer.id,false,true),
  env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json) SELECT ?,?,'turbo-boost-requested',? WHERE EXISTS(SELECT 1 FROM customer_turbo_boosts WHERE id=?)")
   .bind(customer.id,actor.staffId,JSON.stringify({boost_id:input.id,profile:target.mikrotik_profile_name,expires_at_ms:expires,rate_fingerprint:rateFingerprint,billing_changed:false}),input.id)];
 try{const saved=await env.DB.batch(statements);if(Number(saved[0].meta.changes)!==1)fail('Customer details or scope changed. Reload before trying again',409);}
 catch(e){if(/UNIQUE constraint failed/i.test(String(e)))fail('This customer already has a boost awaiting completion or restoration',409);throw e;}
}
export async function cancelTurboBoost(env:PaymentPolicyEnv,actor:StaffSession,id:string,queue:Queue){
 const tenant=await turboAccess(env,actor);
 const lease=await env.DB.prepare("SELECT * FROM customer_turbo_boosts WHERE id=? AND tenant_id=? AND status<>'restored'").bind(id,tenant).first<BoostLease>();
 if(!lease||!await inScope(env.DB,actor,lease.customer_id))fail('Boost unavailable in your Branch/POP',404);
 await restoreLease(env.DB,lease,'Restoration requested by staff');
 const customer=await currentCustomer(env.DB,lease.customer_id);
 if(Number(customer?.router_id)!==lease.router_id||String(customer?.username||'').trim()!==lease.username)fail('Router or PPPoE identity changed. Review the original router before restoration',409);
 await env.DB.batch([queue(env.DB,lease.router_id,lease.customer_id),env.DB.prepare('UPDATE customer_turbo_boosts SET restore_command_id=NULL,restore_attempts=0,restore_last_attempt_ms=0 WHERE id=? AND status=\'restoring\'').bind(id),
  env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json) VALUES(?,?,'turbo-boost-cancelled',?)").bind(lease.customer_id,actor.staffId,JSON.stringify({boost_id:id,billing_changed:false}))]);
}

/** Existing compatibility entry point for effective-profile arbitration. Billing
 * restriction/restoration has priority; the unchanged boost guards still decide
 * every faster-rate lease. No second RouterOS engine or frozen caller is added. */
export async function turboDeliveryProfile(env:PaymentPolicyEnv,customer:any,routerId:number,commandId:number|null,canonicalProfile:string,now=Date.now()):Promise<string|null>{
 const billing=await expiredProfileDelivery(env,customer,routerId,commandId,canonicalProfile,now);
 const lease=await openLease(env,Number(customer.id));
 if(billing.handled){
  if(lease&&lease.status!=='restoring')await restoreLease(env.DB,lease,'Billing profile restriction takes priority over the temporary boost');
  // A shared normal-profile delivery may truthfully restore both independent
  // leases using this same actual command/ACK. Restricted deliveries cannot.
  if(billing.profile!==canonicalProfile)return billing.profile;
 }
 if(!lease)return canonicalProfile;
 let reviewedRates:Map<string,string>|null=null;
 let reason=turboInvalidReason(lease,customer,await featureEnabled(env,'night_boost'),now);
 if(!reason&&!await leaseActorAllowed(env,lease))reason='The requesting staff member no longer has access';
 if(!reason){
  const rates=await boostRates(env.DB,routerId);reviewedRates=rates;
  if(!turboFasterRate(rates.get(lease.baseline_profile),rates.get(lease.boost_profile)))reason='The verified higher-rate profile is unavailable';
  else if(await turboRateFingerprint(lease.baseline_profile,lease.boost_profile,rates)!==lease.rate_fingerprint)reason='The reviewed profile rates changed';
 }
 if(reason&&lease.status!=='restoring')await restoreLease(env.DB,lease,reason);
 const boost=lease.status!=='restoring'&&!reason;
 if(commandId){
  if(boost){
   // The final write fences a cancellation, a rate edit and a changed Internet intent.
   // If this loses a race the caller must not send its earlier customer snapshot.
   const saved=await env.DB.prepare(`UPDATE customer_turbo_boosts SET boost_command_id=?,updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND status=? AND expires_at_ms>?
    AND EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
     JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
     JOIN staff actor ON actor.id=? LEFT JOIN hrm_staff_account_controls account ON account.staff_id=actor.id
     WHERE c.id=? AND c.archived_at IS NULL AND trim(c.username)=? AND c.package_id IS ?
     AND COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id)=?
     AND COALESCE(NULLIF(trim(c.mikrotik_profile),''),p.mikrotik_profile_name)=?
     AND lower(c.status)='active' AND lower(c.billing_status)='active'
     AND ctrl.version=? AND ctrl.desired_state='on' AND ctrl.requested_pppoe_username=trim(c.username)
     AND actor.is_active=1 AND COALESCE(account.login_enabled,1)=1 AND COALESCE(account.revoked_after_ms,0)<?
     AND ((actor.role IN ('admin','super_admin')
       AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes s WHERE s.staff_id=actor.id)
       AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=actor.id)) OR ${STAFF_CUSTOMER_SCOPE_SQL}))
    AND EXISTS(SELECT 1 FROM mikrotik_ppp_profiles WHERE router_id=? AND profile_name=? AND rate_limit IS ?)
    AND EXISTS(SELECT 1 FROM mikrotik_ppp_profiles WHERE router_id=? AND profile_name=? AND rate_limit IS ?)`)
    .bind(commandId,lease.id,lease.status,now,lease.actor_staff_id,lease.customer_id,lease.username,lease.package_id,
     lease.router_id,lease.baseline_profile,lease.control_version,lease.authorized_at_ms,lease.actor_staff_id,
     routerId,lease.baseline_profile,reviewedRates?.get(lease.baseline_profile)??null,
     routerId,lease.boost_profile,reviewedRates?.get(lease.boost_profile)??null).run();
   if(Number(saved.meta.changes)!==1){await restoreLease(env.DB,lease,'Customer, authorization or profile rates changed before delivery');return null;}
  }else await env.DB.prepare(`UPDATE customer_turbo_boosts SET restore_attempts=MIN(3,restore_attempts+CASE WHEN restore_command_id IS ? THEN 0 ELSE 1 END),restore_last_attempt_ms=?,restore_command_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='restoring'`)
   .bind(commandId,now,commandId,lease.id).run();
 }
 return boost?lease.boost_profile:canonicalProfile;
}

export async function acknowledgeTurboBoost(env:PaymentPolicyEnv,routerId:number,result:{commandId:number;customerId:number;username:string;profile:string|null;profileSynced:boolean;enabled:boolean}){
 await acknowledgeExpiredProfile(env,routerId,result);
 const lease=await openLease(env,result.customerId);if(!lease||routerId!==lease.router_id)return;
 const customer=await currentCustomer(env.DB,lease.customer_id);if(!customer)return;
 const expected=await turboDeliveryProfile(env,customer,routerId,null,profileOf(customer));
 if(!result.profileSynced||result.profile!==expected||result.username!==String(customer.username||'').trim())return;
 const current=await openLease(env,result.customerId);if(!current)return;
 const active=current.status==='queued'&&result.enabled&&current.boost_command_id===result.commandId&&expected===current.boost_profile&&Date.now()<current.expires_at_ms;
 const restored=current.status==='restoring'&&current.restore_command_id===result.commandId&&expected===profileOf(customer)
  &&Number(customer.router_id)===routerId&&result.username===lease.username;
 if(!active&&!restored)return;
 await env.DB.batch([env.DB.prepare('UPDATE customer_turbo_boosts SET status=?,reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status=?')
  .bind(active?'active':'restored',active?'Router confirmed the temporary profile':'Router confirmed the current customer profile',lease.id,active?'queued':'restoring'),
  env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT ?,'turbo-boost-confirmed',? WHERE changes()=1")
   .bind(lease.customer_id,JSON.stringify({boost_id:lease.id,command_id:result.commandId,status:active?'active':'restored',billing_changed:false}))]);
}

/** Bounded five-minute reconciliation. Restores current intent, never a stale saved profile. */
export async function reconcileTurboBoosts(env:PaymentPolicyEnv,queue:Queue,now=Date.now()){
 if(!await turboReady(env.DB))return;
 const tenant=await installationTenant(env),enabled=await featureEnabled(env,'night_boost');
 const leases=(await env.DB.prepare(`SELECT * FROM customer_turbo_boosts WHERE tenant_id=? AND status<>'restored'
  ORDER BY CASE WHEN status='restoring' OR expires_at_ms<=? THEN 0 ELSE 1 END,checked_at_ms,expires_at_ms,id LIMIT 10`).bind(tenant,now).all<BoostLease>()).results;
 for(const lease of leases){
  const customer=await currentCustomer(env.DB,lease.customer_id);
  let reason=turboInvalidReason(lease,customer,enabled,now)||(!await leaseActorAllowed(env,lease)?'The requesting staff member no longer has access':null);
  if(!reason&&lease.status!=='restoring'){
   const rates=await boostRates(env.DB,lease.router_id);
   if(await turboRateFingerprint(lease.baseline_profile,lease.boost_profile,rates)!==lease.rate_fingerprint)reason='The reviewed profile rates changed';
  }
  if(reason&&lease.status!=='restoring')await restoreLease(env.DB,lease,reason);
  await env.DB.prepare('UPDATE customer_turbo_boosts SET checked_at_ms=? WHERE id=?').bind(now,lease.id).run();
  // The billing controller owns its own queue/receipt while it has an open
  // restriction. Do not generate repetitive boost restorations over that intent.
  if(customer&&(await expiredProfileDelivery(env,customer,lease.router_id,null,profileOf(customer),now)).handled)continue;
  if(lease.status==='restoring'&&customer&&!customer.archived_at
    &&Number(customer.router_id)===lease.router_id&&String(customer.username||'').trim()===lease.username){
   const command=lease.restore_command_id?await env.DB.prepare('SELECT status FROM mikrotik_agent_commands WHERE id=?').bind(lease.restore_command_id).first<{status:string}>():null;
   const failed=command?.status==='failed';
   if(failed&&lease.restore_attempts>=3){
    await env.DB.prepare("UPDATE customer_turbo_boosts SET reason='Restoration failed after three deliveries; review the router and retry explicitly' WHERE id=? AND status='restoring'").bind(lease.id).run();
   }else if(lease.restore_command_id==null||(failed&&now-lease.restore_last_attempt_ms>=300000)){
    await queue(env.DB,lease.router_id,lease.customer_id).run();
   }
  }
 }
}
