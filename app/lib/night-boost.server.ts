import {routerFor,modesFor,withRest,type CascadeEnv} from "./mikrotik-cascade.server";
import {canManageFeatures,featureEnabled} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import type {StaffSession} from "./auth.server";
type Schedule={router_id:number;enabled:number;zone:string;start_min:number;end_min:number;base_profile:string;boost_profile:string;revision:number};
export function inNightWindow(zone:string,start:number,end:number,now:number){
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone:zone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
 const n=Number(parts.find(p=>p.type==="hour")!.value)*60+Number(parts.find(p=>p.type==="minute")!.value);
 return start<end?n>=start&&n<end:n>=start||n<end;
}
export async function nightSettings(env:PaymentPolicyEnv,actor:StaffSession,router:number){
 if(!await canManageFeatures(env,actor)||!await featureEnabled(env,"night_boost"))return null;
 const tenant=await installationTenant(env);
 const [schedule,profiles]=await Promise.all([env.DB.prepare("SELECT * FROM router_night_schedules WHERE router_id=? AND tenant_id=?").bind(router,tenant).first<Schedule>(),
  env.DB.prepare("SELECT DISTINCT profile_name FROM mikrotik_ppp_profiles WHERE router_id=? ORDER BY profile_name").bind(router).all<{profile_name:string}>()]);
 return {schedule,profiles:profiles.results.map(p=>p.profile_name)};
}
export async function saveNight(env:PaymentPolicyEnv,actor:StaffSession,router:number,data:Partial<Schedule>){
 const settings=await nightSettings(env,actor,router);
 if(!settings)throw new Response("Feature unavailable",{status:403});
 const {zone,base_profile,boost_profile,start_min,end_min,enabled,revision}=data;
 if(!zone||zone.length>100||!base_profile||!boost_profile||!settings.profiles.includes(base_profile)||!settings.profiles.includes(boost_profile)||base_profile===boost_profile||
    !Number.isInteger(start_min)||!Number.isInteger(end_min)||start_min!<0||end_min!<0||start_min!>1439||end_min!>1439||start_min===end_min||!(enabled===1||enabled===0)||
    !Number.isSafeInteger(revision)||revision!<0)throw new Response("Invalid schedule or unavailable router profile",{status:400});
 try{inNightWindow(zone,start_min!,end_min!,Date.now());}catch{throw new Response("Unknown time zone",{status:400});}
 const tenant=await installationTenant(env),db=env.DB;
 const write=revision===0?db.prepare("INSERT INTO router_night_schedules(router_id,tenant_id,enabled,zone,start_min,end_min,base_profile,boost_profile) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING").bind(router,tenant,enabled,zone,start_min,end_min,base_profile,boost_profile):
 db.prepare("UPDATE router_night_schedules SET enabled=?,zone=?,start_min=?,end_min=?,base_profile=?,boost_profile=?,revision=revision+1 WHERE router_id=? AND tenant_id=? AND revision=?").bind(enabled,zone,start_min,end_min,base_profile,boost_profile,router,tenant,revision);
 const [,r]=await db.batch([db.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant),write,
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.night_schedule','network','router',?,? WHERE changes()=1").bind(actor.staffId,String(router),JSON.stringify({enabled,zone,start_min,end_min,base_profile,boost_profile}))]);
 if(!r.meta.changes)throw new Response("Schedule changed. Reload before saving.",{status:409});
}
const eligible=`SELECT c.id FROM customers c LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id)
 WHERE r.id=? AND r.is_active=1 AND c.archived_at IS NULL AND lower(c.status)='active' AND lower(c.billing_status)='active'
 AND lower(c.protocol_type)='pppoe' AND coalesce(nullif(trim(c.mikrotik_profile),''),CASE WHEN p.mikrotik_router_id=r.id THEN p.mikrotik_profile_name END)=?
 AND NOT EXISTS(SELECT 1 FROM customer_connection_control q WHERE q.customer_id=c.id AND q.desired_state='off')
 AND NOT EXISTS(SELECT 1 FROM customer_mikrotik_service_desired m WHERE m.customer_id=c.id AND (m.manual_override=1 OR m.desired_enabled=0))`;
export async function tickNightBoost(env:PaymentPolicyEnv,now:number){
 const db=env.DB;
 if(!await db.prepare("SELECT 1 FROM sqlite_master WHERE name='router_night_schedules'").first())return;
 const tenant=await installationTenant(env),plans=await db.prepare("SELECT * FROM router_night_schedules WHERE tenant_id=?").bind(tenant).all<Schedule>();
 if(!plans.results.length)return;
 const enabled=await featureEnabled(env,"night_boost");
 for(const s of plans.results){
  const active=enabled&&s.enabled===1&&inNightWindow(s.zone,s.start_min,s.end_min,now);
  const fence="EXISTS(SELECT 1 FROM router_night_schedules WHERE router_id=? AND tenant_id=? AND revision=?)";
  if(active){
   await db.prepare("INSERT OR IGNORE INTO router_night_members(router_id,customer_id,base_profile,boost_profile) SELECT ?,id,?,? FROM ("+eligible+") e WHERE "+fence+" AND NOT EXISTS(SELECT 1 FROM router_night_members m WHERE m.router_id=? AND m.customer_id=e.id) ORDER BY id LIMIT 100").bind(s.router_id,s.base_profile,s.boost_profile,s.router_id,s.base_profile,s.router_id,tenant,s.revision,s.router_id).run();
  }
  const router=await routerFor(db,s.router_id);
  if(!router)continue;
  const mode=(await modesFor(db,s.router_id)).filter(m=>m.enabled&&m.mode_key!=="outbound_agent").sort((a,b)=>a.priority-b.priority)[0];
  if(!mode)continue;
  const paused=await db.prepare("SELECT paused FROM router_maintenance_policies WHERE router_id=? AND tenant_id=?").bind(s.router_id,tenant).first<{paused:number}>();
  if(paused?.paused)continue;
  type Member={customer_id:number;username:string;base_profile:string;boost_profile:string;internal_id:string|null;applied:number;wanted:number};
  const members=await db.prepare("SELECT m.*,c.username,(? AND m.base_profile=? AND m.boost_profile=? AND m.customer_id IN ("+eligible+")) wanted FROM router_night_members m JOIN customers c ON c.id=m.customer_id WHERE m.router_id=? AND retry_ms<=? AND (m.applied=0 OR NOT wanted) ORDER BY retry_ms,m.customer_id LIMIT 12").bind(Number(active),s.base_profile,s.boost_profile,s.router_id,s.base_profile,s.router_id,now).all<Member>();
  for(const row of members.results){
   // Reserve the exact row, including its revision, before transport. Failed writes retain their recovery state.
   const lease=now+90000;
   const lock=await db.prepare("UPDATE router_night_members SET retry_ms=? WHERE router_id=? AND customer_id=? AND retry_ms<=? AND "+fence).bind(lease,s.router_id,row.customer_id,now,s.router_id,tenant,s.revision).run();
   if(!lock.meta.changes)continue;
   if(!row.wanted&&!row.internal_id){
    await db.prepare("DELETE FROM router_night_members WHERE router_id=? AND customer_id=? AND internal_id IS NULL AND retry_ms=?").bind(s.router_id,row.customer_id,lease).run();
    continue;
   }
   try{
    await withRest(env as CascadeEnv,router,mode,async call=>{
     const path="/ppp/secret?.proplist=.id,name,profile,comment,disabled&name="+encodeURIComponent(row.username);
     const matches=await call(path),record=Array.isArray(matches)&&matches.length===1?matches[0]:null;
     if(!record||record.comment!=="JupiterBD ERP customer "+row.customer_id||record.name!==row.username||!/^\*[a-f0-9]+$/i.test(record[".id"])||
       (row.internal_id?row.internal_id!==record[".id"]:record.comment!=="JupiterBD ERP customer "+row.customer_id))throw Error("Account identity mismatch");
     const target=row.wanted?row.boost_profile:row.base_profile;
     if(row.wanted&&String(record.disabled)!=="false")throw Error("Service is disabled");
     if(record.profile!==target){
      if(record.profile!==(row.wanted?row.base_profile:row.boost_profile))throw Error("Router profile changed");
      const bound=await db.prepare("UPDATE router_night_members SET internal_id=? WHERE router_id=? AND customer_id=? AND retry_ms=? AND "+fence).bind(record[".id"],s.router_id,row.customer_id,lease,s.router_id,tenant,s.revision).run();
      if(!bound.meta.changes)throw Error("Schedule changed");
      await call("/ppp/secret/"+encodeURIComponent(record[".id"]),"PATCH",{profile:target});
      const check=await call(path);
      if(!Array.isArray(check)||check.length!==1||check[0][".id"]!==record[".id"]||check[0].profile!==target)throw Error("Profile readback unavailable");
     }else if(row.wanted&&!row.internal_id)throw Error("Profile already assigned outside schedule");
     const write=row.wanted?db.prepare("UPDATE router_night_members SET applied=1,last_error=NULL,retry_ms=0 WHERE router_id=? AND customer_id=? AND retry_ms=?"):
      db.prepare("DELETE FROM router_night_members WHERE router_id=? AND customer_id=? AND retry_ms=?");
     await write.bind(s.router_id,row.customer_id,lease).run();
    });
   }catch{
    await db.prepare("UPDATE router_night_members SET last_error='Profile verification or transport unavailable',retry_ms=? WHERE router_id=? AND customer_id=? AND retry_ms=?").bind(now+300000,s.router_id,row.customer_id,lease).run();
   }
  }
 }
}
