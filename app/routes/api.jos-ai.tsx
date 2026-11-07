import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

type JosEnv = AuthEnv & { OPENAI_API_KEY?: string; JOS_AI_MODEL?: string };
const headers = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const safeText = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0,max) : "";
function redactSecrets(value:string){
 return value
  .replace(/\\b(sk-[A-Za-z0-9_-]{12,})\\b/g,"[REDACTED_API_KEY]")
  .replace(/\\b(Bearer\\s+)[A-Za-z0-9._~-]{12,}/gi,"$1[REDACTED_TOKEN]")
  .replace(/((?:password|passcode|api[_ -]?key|secret|otp|pin)\\s*[:=]\\s*)[^\\s,;]+/gi,"$1[REDACTED]");
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return json({ success:false,error:"Method not allowed" },405);
  if (request.headers.get("Content-Type")?.includes("application/json") !== true) return json({success:false,error:"JSON request required."},415);
  const origin=request.headers.get("Origin");
  if(origin && origin!==new URL(request.url).origin) return json({success:false,error:"Cross-origin request blocked."},403);
  const env=context.cloudflare.env as JosEnv;
  const [staff,client]=await Promise.all([
    getStaffSession(env,request).catch(()=>null),
    getClientSession(env,request).catch(()=>null)
  ]);
  if(!staff&&!client) return json({success:false,error:"Please sign in first."},401);
  const isSuperAdmin=staff?.role==="super_admin";
  const actorType=isSuperAdmin?"super_admin":staff?"staff":"client";
  const actorId=staff?String(staff.staffId):String(client!.customerId);
  const actorRole=staff?.role||"client";
  const actorLabel=staff?.name||client!.name;
  const prompt=redactSecrets(safeText((await request.json().catch(()=>null) as Record<string,unknown>|null)?.prompt,4000));
  if(prompt.length<2) return json({success:false,error:"Please enter a question or instruction."},400);
  const interactionId=crypto.randomUUID();
  const permissionScope={role:actorRole,permissions:staff?.permissions||[],mode:isSuperAdmin?"super_admin_assistant_no_execution":staff?"help_only_no_actions":"customer_portal_help_only"};
  const ip=request.headers.get("CF-Connecting-IP")||"";
  const ua=(request.headers.get("User-Agent")||"").slice(0,500);
  const model=(env.JOS_AI_MODEL||"gpt-6-luna").slice(0,80);
  const instructions=isSuperAdmin
    ? "You are Jos AI for JupiterBD ISP ERP. Assist the Super Admin with planning, explaining and drafting tasks. You MUST NOT execute, claim to execute, or call any system tool. No ERP tools are connected. Clearly label proposed actions as proposals requiring a separately authorized backend workflow. Never claim changes were made. Protect customer and staff data; do not invent database facts. Reply in Bengali when the user writes Bengali."
    : staff
      ? "You are Jos AI, a read-only ERP usage guide for staff. Explain only general steps for using ERP features within the user's role. You have no access to records or tools. Do not perform actions, reveal other users' data, bypass permissions, or explain how to bypass controls. For tasks outside the user's role, direct them to an authorized manager or Super Admin. Reply in Bengali when appropriate."
      : "You are Jos AI, a read-only customer portal help assistant for JupiterBD ISP customers. Explain only general portal usage, how to view bills, payments, packages and submit support requests. You cannot access this customer's account data, cannot look up or disclose any account details, and cannot change packages, payments, credentials, services or settings. Never ask for passwords, OTPs, NID, payment PINs or full card/bank details. Direct account-specific issues to the authenticated customer portal support process. Reply in Bengali when appropriate.";
  try {
    await env.DB.prepare("INSERT INTO jos_ai_audit_logs (interaction_id,event_type,actor_type,actor_id,actor_role,actor_label,prompt_text,permission_scope_json,status,ip_address,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(interactionId,"prompt_received",actorType,actorId,actorRole,actorLabel,prompt,JSON.stringify(permissionScope),"received",ip,ua).run();
  } catch { return json({success:false,error:"Jos AI audit storage is not ready. Apply the Jos AI audit migration first."},503); }
  if(!env.OPENAI_API_KEY) {
    await env.DB.prepare("INSERT INTO jos_ai_audit_logs (interaction_id,event_type,actor_type,actor_id,actor_role,actor_label,permission_scope_json,status,error_text,ip_address,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(interactionId,"tool_failed",actorType,actorId,actorRole,actorLabel,JSON.stringify(permissionScope),"blocked_no_api_key","OPENAI_API_KEY is not configured",ip,ua).run();
    return json({success:false,error:"Jos AI is currently in Demo Mode. The Super Admin must configure the OPENAI_API_KEY Worker Secret before live replies are enabled.",demo:true},503);
  }
  try {
    const response=await fetch("https://api.openai.com/v1/responses",{
      method:"POST",
      headers:{"Authorization":"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({model,instructions,input:prompt,max_output_tokens:700,store:false})
    });
    const data=await response.json() as {output?:Array<{type?:string;content?:Array<{type?:string;text?:string}>}>;error?:{message?:string};id?:string};
    if(!response.ok) throw new Error(data.error?.message||"OpenAI request failed ("+response.status+").");
    const answer=(data.output||[]).flatMap(x=>x.content||[]).filter(x=>x.type==="output_text").map(x=>x.text||"").join("\n").slice(0,10000);
    if(!answer) throw new Error("Jos AI returned an empty response.");
    await env.DB.prepare("INSERT INTO jos_ai_audit_logs (interaction_id,event_type,actor_type,actor_id,actor_role,actor_label,response_text,permission_scope_json,status,tool_name,output_json,ip_address,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(interactionId,"response_generated",actorType,actorId,actorRole,actorLabel,answer,JSON.stringify(permissionScope),"completed","openai.responses",JSON.stringify({response_id:data.id||null,model}),ip,ua).run();
    return json({success:true,answer,interaction_id:interactionId,mode:isSuperAdmin?"super_admin_assistant":staff?"staff_help":"customer_help"});
  } catch(error) {
    const message=error instanceof Error?error.message:"Unknown AI error";
    await env.DB.prepare("INSERT INTO jos_ai_audit_logs (interaction_id,event_type,actor_type,actor_id,actor_role,actor_label,permission_scope_json,status,error_text,ip_address,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(interactionId,"tool_failed",actorType,actorId,actorRole,actorLabel,JSON.stringify(permissionScope),"failed",message.slice(0,1000),ip,ua).run().catch(()=>null);
    return json({success:false,error:"Jos AI could not respond. The failure has been recorded."},502);
  }
}
