import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { allowsLegacySmsInstallation, isSmsModuleEnabled } from "../lib/sms";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const actor=await getStaffSession(env,request);
  const headers={"Cache-Control":"no-store"};
  if(!actor)return Response.json({success:false,error:"Authentication required."},{status:401,headers});
  if(!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage"))
    return Response.json({success:false,error:"SMS administration permission required."},{status:403,headers});
  // Queue and legacy log tables are installation-scoped, not tenant-keyed.
  // Until shared-database isolation is implemented, do not expose either here.
  if(!allowsLegacySmsInstallation(env))
    return Response.json({success:false,error:"Isolated installation required."},{status:403,headers});
  if(!await isSmsModuleEnabled(env.DB))return Response.json({success:false,skipped:true,error:"SMS module is disabled."},{status:403,headers});
  const raw=new URL(request.url).searchParams.get("limit")??"50";
  const limit=/^[1-9]\d{0,2}$/.test(raw)?Math.min(100,Number(raw)):50;
  const logs=await env.DB.prepare("SELECT id,level,category,message,created_at FROM system_logs WHERE category='system' AND message LIKE 'SMS%' ORDER BY created_at DESC LIMIT ?").bind(limit).all();
  // Read-only reconciliation worklist. Do not return recipients, invoice contents,
  // provider errors or message text. Never offer a replay action for uncertain SMS.
  const review=await env.DB.prepare(`
    SELECT id AS queue_id,invoice_id,attempts,status,updated_at,
      CASE WHEN status='sending' THEN 'interrupted'
           WHEN status='not_configured' THEN 'configuration_required'
           ELSE 'delivery_unconfirmed' END AS review_reason
    FROM invoice_notification_queue
    WHERE channel='sms' AND attempts>0
      AND (status IN ('failed','not_configured') OR (status='sending' AND updated_at<datetime('now','-30 minutes')))
    ORDER BY updated_at DESC,id DESC LIMIT ?
  `).bind(limit).all();
  // Neither a partial nor an ambiguous D1 read is a valid reconciliation result.
  if(logs?.success!==true||!Array.isArray(logs.results)||review?.success!==true||!Array.isArray(review.results))
    return Response.json({success:false,error:"SMS reconciliation unavailable."},{status:503,headers});
  // Recheck the same authorized principal as well as OFF after asynchronous reads.
  const current=await getStaffSession(env,request);
  if(!current||current.staffId!==actor.staffId||!(current.role==="admin"||current.role==="super_admin")||!hasPermission(current,"roles.manage")||!allowsLegacySmsInstallation(env))
    return Response.json({success:false,error:"SMS administration permission required."},{status:403,headers});
  if(!await isSmsModuleEnabled(env.DB))return Response.json({success:false,skipped:true,error:"SMS module is disabled."},{status:403,headers});
  return Response.json({success:true,data:logs.results,manual_review:review.results},{headers});
}
