import type { ActionFunctionArgs } from "react-router";
import { destroyAdminSession,expiredSessionCookie,getStaffSession,type AuthEnv } from "../lib/auth.server";
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request);
 if(session){
  const event=new URL(request.url).searchParams.get("reason")==="idle_timeout"?"idle_timeout":"logout";
  const ip=request.headers.get("CF-Connecting-IP")||"unknown",ua=(request.headers.get("User-Agent")||"").slice(0,512);
  await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent) VALUES(?,?,?,?)").bind(session.staffId,event,ip,ua).run();
 }
 await destroyAdminSession(env,request);
 return new Response(null,{status:303,headers:{Location:new URL("/login",request.url).toString(),"Set-Cookie":expiredSessionCookie(),"Cache-Control":"no-store"}});
}
