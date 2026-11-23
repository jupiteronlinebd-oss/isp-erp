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
  if(!admin && !await env.DB.prepare(`SELECT 1 FROM erp_mikrotik_routers r JOIN staff_branch_scopes s ON s.branch_id=r.branch_id
    AND (s.pop_id IS NULL OR s.pop_id=r.pop_id) WHERE s.staff_id=? AND r.id=?`).bind(session.staffId,id).first())
    return reply({success:false,error:"Router outside assigned scope"},403);
  return await routerFor(env.DB,id) ?? reply({success:false,error:"Active router required"},404);
}
export async function loader({request,context}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const router=await authorize(request,env,Number(new URL(request.url).searchParams.get("router_id")),false);
  if(router instanceof Response)return router;
  return reply({success:true,modes:exposedModes(await modesFor(env.DB,router.id),router)});
}
export async function action({request,context}:ActionFunctionArgs) {
  if(request.method!=="POST")return reply({success:false,error:"POST required"},405);
  if(!isSameOrigin(request))return reply({success:false,error:"Origin rejected"},403);
  const env=context.cloudflare.env as AuthEnv & CascadeEnv;
  let body;try{body=await request.json() as any;}catch{return reply({success:false,error:"Invalid JSON"},400);}
  const router=await authorize(request,env,Number(body?.router_id),true);
  if(router instanceof Response)return router;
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
  return reply({success:true,modes:exposedModes(await modesFor(env.DB,router.id),router)});
}
