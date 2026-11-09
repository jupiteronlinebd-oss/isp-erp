import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
function allowed(s:any,key:string){return s.role==="admin"||s.role==="super_admin"||hasPermission(s,key)}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"btrc.accounting.manage"))return Response.json({success:false,error:"BTRC settings permission required"},{status:403});
 const isAdmin=session.role==="admin"||session.role==="super_admin";
 const result=await env.DB.prepare("SELECT r.id AS router_id,r.name AS router_name,COALESCE(s.accounting_enabled,0) AS accounting_enabled,COALESCE(s.session_enabled,1) AS session_enabled,COALESCE(s.usage_enabled,1) AS usage_enabled,COALESCE(s.flow_enabled,0) AS flow_enabled,COALESCE(s.nat_enabled,0) AS nat_enabled,COALESCE(s.dns_enabled,0) AS dns_enabled,COALESCE(s.sampling_interval_seconds,60) AS sampling_interval_seconds,COALESCE(s.retention_days,365) AS retention_days FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id LEFT JOIN btrc_accounting_router_settings s ON s.router_id=r.id WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id))) ORDER BY r.name").bind(isAdmin?1:0,session.staffId).all();
 return Response.json({success:true,routers:result.results||[]},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"btrc.accounting.manage"))return Response.json({success:false,error:"BTRC settings permission required"},{status:403});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400})}
 const id=Number(b.router_id),interval=Number(b.sampling_interval_seconds),retention=Number(b.retention_days);
 const flags=["accounting_enabled","session_enabled","usage_enabled","flow_enabled","nat_enabled","dns_enabled"];
 if(!Number.isSafeInteger(id)||id<1||!Number.isInteger(interval)||interval<30||interval>3600||interval%30!==0||!Number.isInteger(retention)||retention<30||retention>3650||flags.some(k=>![0,1,false,true].includes(b[k])))return Response.json({success:false,error:"Invalid router settings. Interval must be 30–3600 seconds in 30-second steps; retention 30–3650 days."},{status:400});
 const isAdmin=session.role==="admin"||session.role==="super_admin";
 const exists=await env.DB.prepare("SELECT r.id FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE r.id=? AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))").bind(id,isAdmin?1:0,session.staffId).first();
 if(!exists)return Response.json({success:false,error:"Router not found in your assigned branch/POP scope."},{status:404});
 const enabled=(k:string)=>b[k]?1:0;
 const masterEnabled=enabled("accounting_enabled");
 await env.DB.prepare("INSERT INTO btrc_accounting_router_settings (router_id,accounting_enabled,session_enabled,usage_enabled,flow_enabled,nat_enabled,dns_enabled,sampling_interval_seconds,retention_days,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?,datetime('now'),?) ON CONFLICT(router_id) DO UPDATE SET accounting_enabled=excluded.accounting_enabled,session_enabled=excluded.session_enabled,usage_enabled=excluded.usage_enabled,flow_enabled=excluded.flow_enabled,nat_enabled=excluded.nat_enabled,dns_enabled=excluded.dns_enabled,sampling_interval_seconds=excluded.sampling_interval_seconds,retention_days=excluded.retention_days,updated_at=datetime('now'),updated_by=excluded.updated_by").bind(id,masterEnabled,masterEnabled?enabled("session_enabled"):0,masterEnabled?enabled("usage_enabled"):0,masterEnabled?enabled("flow_enabled"):0,masterEnabled?enabled("nat_enabled"):0,masterEnabled?enabled("dns_enabled"):0,interval,retention,session.staffId??null).run();
 return Response.json({success:true,message:"BTRC router settings saved. Router-side collection is not automatically changed by this save."},{headers:{"Cache-Control":"no-store"}});
}
