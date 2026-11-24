import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "./auth.server";
import { parseLogFilters, logQuery, type LogRow } from "./cloud-ip-log-query";
export const noStore = {"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
export async function logContext({request,context}:LoaderFunctionArgs, exporting=false){
  const env=context.cloudflare.env as AuthEnv;
  let session;
  try {session=await getStaffSession(env,request,{throwOnError:true});}catch{throw new Response("Session temporarily unavailable",{status:503,headers:noStore});}
  if(!session)throw new Response("Unauthorized",{status:401,headers:noStore});
  const admin=session.role==="admin"||session.role==="super_admin";
  if(!admin&&!hasPermission(session,"btrc.accounting.view"))throw new Response("Forbidden",{status:403,headers:noStore});
  const canExport=admin||hasPermission(session,"btrc.accounting.export");
  if(exporting&&!canExport)throw new Response("Forbidden",{status:403,headers:noStore});
  let filters;
  try{filters=parseLogFilters(new URL(request.url).searchParams);}catch{throw new Response("Invalid report filters. Maximum range: 24 hours (Asia/Dhaka).",{status:400,headers:noStore});}
  return {env,session,admin,canExport,filters};
}
export async function readLogRows(ctx:Awaited<ReturnType<typeof logContext>>,limit:number,offset:number){
  const q=logQuery(ctx.filters,ctx.admin,ctx.session.staffId,limit,offset);
  return (await ctx.env.DB.prepare(q.sql).bind(...q.values).all<LogRow>()).results||[];
}
export async function readLogRouters(ctx:Awaited<ReturnType<typeof logContext>>){
  return (await ctx.env.DB.prepare("SELECT r.id,r.name,COALESCE(s.accounting_enabled,0) AS accounting_enabled,COALESCE(s.flow_enabled,0) AS flow_enabled,COALESCE(s.nat_enabled,0) AS nat_enabled FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers mr ON mr.id=r.mikrotik_router_id LEFT JOIN btrc_accounting_router_settings s ON s.router_id=r.id WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=mr.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=mr.pop_id))) ORDER BY r.name").bind(ctx.admin?1:0,ctx.session.staffId).all<{id:number;name:string;accounting_enabled:number;flow_enabled:number;nat_enabled:number}>()).results||[];
}
