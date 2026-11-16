import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { readDailyBillingPreflight } from "../lib/daily-billing-preflight";

// GET /api/cron/daily-billing is an authenticated, read-only PREVIEW.
// Cron scheduling happens through Cloudflare's scheduled() handler, not a
// publicly callable HTTP job. Never accept a request that disables service.
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session)return Response.json({success:false,error:"Staff authentication required"},{status:401,headers:{"Cache-Control":"no-store"}});
  const admin=session.role==="admin"||session.role==="super_admin";
  if(!admin&&!hasPermission(session,"billing.view"))
    return Response.json({success:false,error:"Billing view permission required"},{status:403,headers:{"Cache-Control":"no-store"}});
  const preview=await readDailyBillingPreflight(env.DB,new Date());
  return Response.json({success:true,...preview,warning:"Preview only. No auto-disconnect, SMS, payment or log deletion has been performed."},{headers:{"Cache-Control":"no-store"}});
}
export async function action() {
  return Response.json({success:false,error:"Read-only billing preflight. HTTP mutations are disabled."},{status:405,headers:{"Cache-Control":"no-store"}});
}
