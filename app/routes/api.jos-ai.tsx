import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

type JosEnv = AuthEnv & { OPENAI_API_KEY?: string; JOS_AI_MODEL?: string };
const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });
const safeText = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0,max) : "";

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return json({ success:false,error:"Method not allowed" },405);
  const env=context.cloudflare.env as JosEnv;
  const session=await getStaffSession(env,request);
  if(!session) return json({success:false,error:"Please sign in first."},401);
  if(request.headers.get("Content-Type")?.includes("application/json")!==true) return json({success:false,error:"JSON request required."},415);
  let body:Record<string,unknown>;
  try { body=await request.json() as Record<string,unknown>; } catch { return json({success:false,error:"Invalid JSON."},400); }
  const prompt=safeText(body.prompt,4000);
  if(prompt.length<2) return json({success:false,error:"Please enter a question or instruction."},400);
  const isSuperAdmin=session.role==="super_admin";
  const interactionId=crypto.randomUUID();
  const actorType=isSuperAdmin?"super_admin":"staff";
  const permissionScope={ role:session.role, permissions:session.permissions, mode:isSuperAdmin?"super_admin_assistant_no_execution":"help_only_no_actions" };
  const ip=request.headers.get("CF-Connecting-IP")||"";
  const ua=(request.headers.get("User-Agent")||"").slice(0,500);
  const model=(env.JOS_AI_MODEL||"gpt-6-astra").slice(0,80);
  const instructions=isSuperAdmin
    ? "You are Jos AI for JupiterBD ISP ERP. You assist the Super Admin with planning, explaining and drafting tasks. You MUST NOT execute, claim to execute, or call any system tool. No ERP tools are connected. Clearly label proposed actions as proposals requiring a separately authorized backend workflow. Never claim changes were made. Protect customer and staff data; do not invent database facts. Reply in Bengali when the user writes Bengali."
    : "You are Jos AI, a read-only ERP usage guide for staff. Explain only general steps for using the ERP. You have no access to customer records, invoices, payments, settings, tools or actions. Do not perform or offer to perform actions, reveal other users' data, bypass permissions, or explain how to bypass controls. If a task is outside the user's role, politely say they need an authorized manager or Super Admin. Reply in Bengali when the user writes Bengali.";
  try {
    await env.DB.prepare("INSERT INTO jos_ai_audit_logs (interaction_id,event_type,actor_type,actor_id,actor_role,actor_label,prompt_text,permission_scope_json,status,ip_address,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(interactionId,"prompt_received",actorType,String(session.staffId),session.role,session.name,prompt,JSON.stringify(permissionScope),"received",ip,ua).run();
  } catch { return json({success:false,error:"Jos AI audit storage is not ready. Apply the Jos AI audit migration first."},503); }
  if(!env.OPENAI_API_KEY) {
    await env.DB.prepare("UPDATE jos_ai_audit_logs SET status='blocked_no_api_key',error_text='OPENAI_API_KEY is not configured' WHERE interaction_id=?").bind(interactionId).run();
    return json({success:false,error:"Jos AI is in Demo Mode. Super Admin must configure OPENAI_API_KEY as a Worker Secret before live AI replies are available.",demo:true},503);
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
      .bind(interactionId,"response_generated",actorType,String(session.staffId),session.role,session.name,answer,JSON.stringify(permissionScope),"completed","openai.responses",JSON.stringify({response_id:data.id||null,model}),ip,ua).run();
    return json({success:true,answer,interaction_id:interactionId,mode:isSuperAdmin?"super_admin_assistant":"staff_help"});
  } catch(error) {
    const message=error instanceof Error?error.message:"Unknown AI error";
    await env.DB.prepare("INSERT INTO jos_ai_audit_logs (interaction_id,event_type,actor_type,actor_id,actor_role,actor_label,permission_scope_json,status,error_text,ip_address,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(interactionId,"tool_failed",actorType,String(session.staffId),session.role,session.name,JSON.stringify(permissionScope),"failed",message.slice(0,1000),ip,ua).run().catch(()=>null);
    return json({success:false,error:"Jos AI could not respond. The failure has been recorded."},502);
  }
}
