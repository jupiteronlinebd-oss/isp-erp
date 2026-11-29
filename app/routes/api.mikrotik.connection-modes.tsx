import {deliveryPolicy,configureDelivery} from "../lib/router-delivery.server";
import {nightSettings,saveNight} from "../lib/night-boost.server";
import {readConflictPolicy} from "../lib/router-conflict.server";
import {routerCandidates,moveCustomers,standbySettings,saveStandby} from "../lib/router-reprovision.server";
import {canManageFeatures} from "../lib/enterprise-controls.server";
import {routerSnapshot,snapshotOwner} from "../lib/router-snapshot.server";
import {routerMaintenance} from "../lib/router-maintenance.server";
import {installationTenant} from "../lib/installation-identity.server";
import {hardwareAccess} from "../lib/hardware-permissions.server";
import {hardwareAllowed} from "../lib/hardware-permissions";
import type { ActionFunctionArgs,LoaderFunctionArgs } from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {modeKeys,endpointUrl,exposedModes,modesFor,probeModes,routerFor,type CascadeEnv,type ModeKey} from "../lib/mikrotik-cascade.server";
import {encryptRouterPassword} from "../lib/mikrotik-credentials.server";

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
async function authorize(request:Request,env:AuthEnv,id:number,manage:boolean) {
  const session=await getStaffSession(env,request);
  if(!session)return reply({success:false,error:"Sign in required"},401);
  if(!Number.isSafeInteger(id)||id<=0)return reply({success:false,error:"Valid router required"},400);
  const admin=["admin","super_admin"].includes(session.role);
  if(!admin && !hasPermission(session,"network.mikrotik.manage") && (manage || !hasPermission(session,"network.mikrotik.view")))
    return reply({success:false,error:"Permission required"},403);
  const assignment=await env.DB.prepare("SELECT branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?").bind(id).first<{branch_id:number|null;pop_id:number|null}>();
  const rights=await hardwareAccess(env.DB,session);
  if(!assignment||!hardwareAllowed(rights,manage?"mikrotik.edit":"mikrotik.view",assignment.branch_id,assignment.pop_id))return reply({success:false,error:"Router permission required"},403);
  if(!admin && !await env.DB.prepare(`SELECT 1 FROM erp_mikrotik_routers r JOIN staff_branch_scopes s ON s.branch_id=r.branch_id
    AND (s.pop_id IS NULL OR s.pop_id=r.pop_id) WHERE s.staff_id=? AND r.id=?`).bind(session.staffId,id).first())
    return reply({success:false,error:"Router outside assigned scope"},403);
  return await routerFor(env.DB,id) ?? reply({success:false,error:"Active router required"},404);
}
export async function loader({request,context}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const router=await authorize(request,env,Number(new URL(request.url).searchParams.get("router_id")),false);
  if(router instanceof Response)return router;
  const actor=await getStaffSession(env,request);
  const query=new URL(request.url).searchParams;
  if(query.get("view")==="candidates"&&actor)return reply({candidates:await routerCandidates(env,actor,router.id,Number(query.get("after")||0))});
  return reply({delivery:await deliveryPolicy(env.DB,router.id),standby:actor&&router.connection_mode==="router_agent"?await standbySettings(env,actor,router.id):null,night:actor?await nightSettings(env,actor,router.id):null,canSetConflict:!!actor&&await canManageFeatures(env,actor),conflict:await readConflictPolicy(env.DB,router.id),reprovision:!!actor&&router.connection_mode==="router_agent"&&await canManageFeatures(env,actor),snapshots:!!actor&&await snapshotOwner(env,actor),success:true,maintenance:await routerMaintenance(env.DB,router.id),modes:exposedModes(await modesFor(env.DB,router.id),router)});
}
export async function action({request,context}:ActionFunctionArgs) {
  if(request.method!=="POST")return reply({success:false,error:"POST required"},405);
  if(!isSameOrigin(request))return reply({success:false,error:"Origin rejected"},403);
  const env=context.cloudflare.env as AuthEnv & CascadeEnv;
  if(request.headers.get("Content-Type")?.startsWith("multipart/form-data")){
    const id=Number(new URL(request.url).searchParams.get("router_id")),router=await authorize(request,env,id,true);
    if(router instanceof Response)return router;
    const actor=await getStaffSession(env,request);
    if(!actor||!await snapshotOwner(env,actor))return reply({success:false,error:"Snapshot access unavailable"},403);
    const length=Number(request.headers.get("Content-Length"));
    if(!Number.isSafeInteger(length)||length<=0||length>8*1024*1024+16384)return reply({success:false,error:"Snapshot size unavailable or exceeds limit"},413);
    return routerSnapshot(env,actor,id,await request.formData());
  }
  let body;try{body=await request.json() as any;}catch{return reply({success:false,error:"Invalid JSON"},400);}
  const router=await authorize(request,env,Number(body?.router_id),true);
  if(router instanceof Response)return router;
  if(body.op==="delivery"){
    const actor=await getStaffSession(env,request);if(!actor)return reply({error:"Sign in required"},401);
    await configureDelivery(env,actor,router.id,body.mode,body.revision,body.release===true);
    return reply({delivery:await deliveryPolicy(env.DB,router.id)});
  }
  if(body.op==="standby"){
    const actor=await getStaffSession(env,request);if(!actor||router.connection_mode!=="router_agent")return reply({error:"Standby unavailable"},403);
    await saveStandby(env,actor,router.id,body.source,body.mode,body.delay,body.revision);
    return reply({standby:await standbySettings(env,actor,router.id)});
  }
  if(body.op==="night_schedule"){
    const actor=await getStaffSession(env,request);if(!actor)return reply({error:"Sign in required"},401);
    if(!(await modesFor(env.DB,router.id)).some(m=>m.enabled&&m.mode_key!=="outbound_agent"))return reply({error:"A REST connection is required"},409);
    await saveNight(env,actor,router.id,body.schedule||{});
    return reply({night:await nightSettings(env,actor,router.id)});
  }
  if(body.op==="conflict_policy"){
    const actor=await getStaffSession(env,request);
    if(!actor||!await canManageFeatures(env,actor))return reply({error:"Main ISP administrator required"},403);
    if(!["erp","hybrid","router","quarantine"].includes(body.mode)||!Number.isSafeInteger(body.revision)||body.revision<0)return reply({error:"Invalid conflict settings"},400);
    if(!(await modesFor(env.DB,router.id)).some(m=>m.enabled&&m.mode_key!=="outbound_agent"))return reply({error:"Enable a verified REST connection for RouterOS identities"},409);
    const tenant=await installationTenant(env);
    const write=body.revision===0?env.DB.prepare("INSERT INTO router_conflict_policies(router_id,tenant_id,mode) VALUES(?,?,?) ON CONFLICT DO NOTHING").bind(router.id,tenant,body.mode):
     env.DB.prepare("UPDATE router_conflict_policies SET mode=?,revision=revision+1 WHERE router_id=? AND tenant_id=? AND revision=?").bind(body.mode,router.id,tenant,body.revision);
    const [,result]=await env.DB.batch([env.DB.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant),write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.conflict_policy','network','router',?,? WHERE changes()=1").bind(actor.staffId,String(router.id),JSON.stringify({mode:body.mode}))]);
    return result.meta.changes?reply({conflict:await readConflictPolicy(env.DB,router.id)}):reply({error:"Settings changed; reload"},409);
  }
  if(body.op==="bulk_reprovision"){
    const actor=await getStaffSession(env,request);if(!actor)return reply({error:"Sign in required"},401);
    return reply({moved:await moveCustomers(env,actor,router.id,body.customers)});
  }
  if(body.op==="maintenance"){
    const actor=await getStaffSession(env,request);
    const delay=body.outage_delay_minutes;
    if(!actor)return reply({success:false,error:"Router permission required"},403);
    if((delay!=null&&(!Number.isSafeInteger(delay)||delay<1||delay>1440))||typeof body.paused!=="boolean"||!Number.isSafeInteger(body.revision)||body.revision<0)return reply({success:false,error:"Invalid policy"},400);
    const tenant=await installationTenant(env);
    const write=body.revision===0?env.DB.prepare("INSERT INTO router_maintenance_policies(router_id,tenant_id,paused,outage_delay_minutes) VALUES(?,?,?,?) ON CONFLICT DO NOTHING").bind(router.id,tenant,Number(body.paused),delay??null):
     env.DB.prepare("UPDATE router_maintenance_policies SET paused=?,outage_delay_minutes=?,revision=revision+1 WHERE router_id=? AND tenant_id=? AND revision=?").bind(Number(body.paused),delay??null,router.id,tenant,body.revision);
    const [,result]=await env.DB.batch([
     env.DB.prepare("INSERT INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?) ON CONFLICT DO NOTHING").bind(tenant),write,
     env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.maintenance','network','router',?,? WHERE changes()=1").bind(actor.staffId,String(router.id),JSON.stringify({paused:body.paused,outage_delay_minutes:delay??null}))
    ]);
    return result.meta.changes?reply({success:true,maintenance:await routerMaintenance(env.DB,router.id)}):reply({success:false,error:"Settings changed; refresh"},409);
  }
  const rows=await modesFor(env.DB,router.id);
  if(body.op==="test_all")await probeModes(env,router,rows);
  else if(body.op==="save"){
    if(!Array.isArray(body.modes)||body.modes.length!==3 || modeKeys.some(k=>!body.modes.some((m:any)=>m?.mode_key===k)) ||
      body.modes.some((m:any)=>typeof m.enabled!=="boolean" || ![1,2,3].includes(m.priority)) ||
      new Set(body.modes.map((m:any)=>m.priority)).size!==3)return reply({success:false,error:"Choose each priority once"},400);
    const statements=[];
    for(const m of body.modes){
      const key=m.mode_key as ModeKey,prev=rows.find(r=>r.mode_key===key);
      const inventory=endpointUrl("https://"+router.host+"/rest");
      const url=key==="outbound_agent"?null:endpointUrl(m.endpoint_url);
      if(key!=="outbound_agent" && ((m.enabled&&!url)||(m.endpoint_url&&!url)))
        return reply({success:false,error:"Enter a public HTTPS /rest endpoint"},400);
      let cipher=prev?.endpoint_url===url?prev.rest_ciphertext:null;
      let user=prev?.endpoint_url===url?prev.rest_username:null;
      if(key!=="outbound_agent" && (m.password || m.username)){
        if(!url || typeof m.username!=="string" || !m.username.trim() || m.username.length>128 || m.username.includes(":") ||
           typeof m.password!=="string" || !m.password || m.password.length>256)
          return reply({success:false,error:"Enter both endpoint username and password"},400);
        user=m.username.trim();cipher=await encryptRouterPassword(m.password,env.NID_ENCRYPTION_KEY);
      }
      if(m.enabled && key!=="outbound_agent" && !cipher && (url!==inventory||!router.password_ciphertext))
        return reply({success:false,error:"Supply credentials for this endpoint"},400);
      const changed=!prev || prev.endpoint_url!==url || prev.rest_ciphertext!==cipher || prev.enabled!==Number(m.enabled);
      statements.push(env.DB.prepare(`INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,endpoint_url,
        rest_username,rest_ciphertext,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(router_id,mode_key) DO UPDATE SET
        enabled=excluded.enabled,priority=excluded.priority,endpoint_url=excluded.endpoint_url,rest_username=excluded.rest_username,
        rest_ciphertext=excluded.rest_ciphertext,updated_at=excluded.updated_at,health_status=CASE WHEN ? THEN 'not_tested' ELSE health_status END,
        is_active_route=CASE WHEN ? THEN 0 ELSE is_active_route END,latency_ms=CASE WHEN ? THEN NULL ELSE latency_ms END,
        last_checked_at=CASE WHEN ? THEN NULL ELSE last_checked_at END,last_error=CASE WHEN ? THEN NULL ELSE last_error END`)
        .bind(router.id,key,Number(m.enabled),m.priority,url,user,cipher,new Date().toISOString(),...Array(5).fill(Number(changed))));
    }
    await env.DB.batch(statements);
  }else return reply({success:false,error:"Unknown operation"},400);
  return reply({success:true,maintenance:await routerMaintenance(env.DB,router.id),modes:exposedModes(await modesFor(env.DB,router.id),router)});
}
