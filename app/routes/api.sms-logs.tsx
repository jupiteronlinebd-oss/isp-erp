import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { isSmsModuleEnabled } from "../lib/sms";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const actor=await getStaffSession(env,request);
  const headers={"Cache-Control":"no-store"};
  if(!actor)return Response.json({success:false,error:"Authentication required."},{status:401,headers});
  if(!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage"))
    return Response.json({success:false,error:"SMS administration permission required."},{status:403,headers});
  if(!await isSmsModuleEnabled(env.DB))return Response.json({success:false,skipped:true,error:"SMS module is disabled."},{status:403,headers});
  const raw=new URL(request.url).searchParams.get("limit")??"50";
  const limit=/^[1-9]\d{0,2}$/.test(raw)?Math.min(100,Number(raw)):50;
  const {results}=await env.DB.prepare("SELECT id,level,category,message,created_at FROM system_logs WHERE category='system' AND message LIKE 'SMS%' ORDER BY created_at DESC LIMIT ?").bind(limit).all();
  return Response.json({success:true,data:results},{headers});
}
