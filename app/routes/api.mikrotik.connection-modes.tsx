import {routerMaintenance} from "../lib/router-maintenance.server";
import {installationTenant} from "../lib/installation-identity.server";
import {hardwareAccess} from "../lib/hardware-permissions.server";
import {hardwareAllowed} from "../lib/hardware-permissions";
import type { ActionFunctionArgs,LoaderFunctionArgs } from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {modeKeys,endpointUrl,exposedModes,modesFor,probeModes,routerFor,type CascadeEnv,type ModeKey} from "../lib/mikrotik-cascade.server";
import {encryptRouterPassword,routerEndpointCredentialScope} from "../lib/mikrotik-credentials.server";
import {tenantForWorkspace} from "../lib/mikrotik-workspace.server";

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
async function authorize(request:Request,env:AuthEnv,id:number,manage:boolean) {
  const session=await getStaffSession(env,request);
  if(!session)return reply({success:false,error:"Sign in required"},401);
  if(!Number.isSafeInteger(id)||id<=0)return reply({success:false,error:"Valid router required"},400);
  const tenant=await tenantForWorkspace(env);
  const admin=["admin","super_admin"].includes(session.role);
  if(!admin && !hasPermission(session,"network.mikrotik.manage") && (manage || !hasPermission(session,"network.mikrotik.view")))
    return reply({success:false,error:"Permission required"},403);
  const assignment=await env.DB.prepare(`SELECT branch_id,pop_id FROM erp_mikrotik_routers r WHERE id=? AND is_active=1
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)`).bind(id,tenant).first<{branch_id:number|null;pop_id:number|null}>();
  const rights=await hardwareAccess(env.DB,session);
  if(!assignment||!hardwareAllowed(rights,manage?"mikrotik.edit":"mikrotik.view",assignment.branch_id,assignment.pop_id))return reply({success:false,error:"Router permission required"},403);
  if(!admin && !await env.DB.prepare(`SELECT 1 FROM erp_mikrotik_routers r JOIN staff_branch_scopes s ON s.branch_id=r.branch_id
    AND (s.pop_id IS NULL OR s.pop_id=r.pop_id) WHERE s.staff_id=? AND r.id=?`).bind(session.staffId,id).first())
    return reply({success:false,error:"Router outside assigned scope"},403);
  const router=await routerFor(env.DB,id,tenant);
  return router?{...router,tenant,actorId:session.staffId}:reply({success:false,error:"Active router required"},404);
}
export async function loader({request,context}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const router=await authorize(request,env,Number(new URL(request.url).searchParams.get("router_id")),false);
  if(router instanceof Response)return router;
  return reply({success:true,maintenance:await routerMaintenance(env.DB,router.id),modes:exposedModes(await modesFor(env.DB,router.id,router.tenant),router)});
}
export async function action({request,context}:ActionFunctionArgs) {
  if(request.method!=="POST")return reply({success:false,error:"POST required"},405);
  if(!isSameOrigin(request))return reply({success:false,error:"Origin rejected"},403);
  const env=context.cloudflare.env as AuthEnv & CascadeEnv;
  let body;try{body=await request.json() as any;}catch{return reply({success:false,error:"Invalid JSON"},400);}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.hasOwn(body,"tenant_id"))return reply({success:false,error:"Invalid request identity"},400);
  const router=await authorize(request,env,Number(body?.router_id),true);
  if(router instanceof Response)return router;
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
  const rows=await modesFor(env.DB,router.id,router.tenant);
  if(body.op==="test_all")await probeModes(env,router,rows,router.actorId);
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
        const managed=await env.DB.prepare("SELECT created_operation FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?")
          .bind(router.tenant,router.id).first<{created_operation:string|null}>();
        user=m.username.trim();cipher=await encryptRouterPassword(m.password,env.NID_ENCRYPTION_KEY,
          routerEndpointCredentialScope(router.tenant,router.id,managed?.created_operation??null,key));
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
  return reply({success:true,maintenance:await routerMaintenance(env.DB,router.id),modes:exposedModes(await modesFor(env.DB,router.id,router.tenant),router)});
}
