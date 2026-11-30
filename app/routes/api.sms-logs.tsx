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
  // Queue and legacy log tables are installation-scoped, not tenant-keyed.
  // Until shared-database isolation is implemented, do not expose either here.
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)
    return Response.json({success:false,error:"Isolated installation required."},{status:403,headers});
  if(!await isSmsModuleEnabled(env.DB))return Response.json({success:false,skipped:true,error:"SMS module is disabled."},{status:403,headers});
  const raw=new URL(request.url).searchParams.get("limit")??"50";
  const limit=/^[1-9]\d{0,2}$/.test(raw)?Math.min(100,Number(raw)):50;
  const {results}=await env.DB.prepare("SELECT id,level,category,message,created_at FROM system_logs WHERE category='system' AND message LIKE 'SMS%' ORDER BY created_at DESC LIMIT ?").bind(limit).all();
  // Read-only reconciliation worklist. Do not return recipients, invoice contents,
  // provider errors or message text. Never offer a replay action for uncertain SMS.
  const {results:manualReview}=await env.DB.prepare(`
    SELECT id AS queue_id,invoice_id,attempts,status,updated_at,
      CASE WHEN status='sending' THEN 'interrupted'
           WHEN status='not_configured' THEN 'configuration_required'
           ELSE 'delivery_unconfirmed' END AS review_reason
    FROM invoice_notification_queue
    WHERE channel='sms' AND attempts>0
      AND (status IN ('failed','not_configured') OR (status='sending' AND updated_at<datetime('now','-30 minutes')))
    ORDER BY updated_at DESC,id DESC LIMIT ?
  `).bind(limit).all();
  // Recheck OFF after asynchronous reads before returning any records.
  if(!await isSmsModuleEnabled(env.DB))return Response.json({success:false,skipped:true,error:"SMS module is disabled."},{status:403,headers});
  return Response.json({success:true,data:results,manual_review:manualReview},{headers});
}
