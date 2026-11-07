import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.transfer.approve")) return Response.json({success:false,error:"Transfer approval permission required"},{status:403});
  const {results}=await env.DB.prepare("SELECT * FROM payment_transfer_requests WHERE status='pending' ORDER BY created_at ASC LIMIT 100").all();
  return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.transfer.approve")) return Response.json({success:false,error:"Transfer approval permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const id=Number(input.request_id);
  const decision=input.decision==="approve"?"approved":input.decision==="reject"?"rejected":null;
  const reason=typeof input.reason==="string"?input.reason.trim().slice(0,500):"";
  if(!Number.isSafeInteger(id)||id<=0||!decision) return Response.json({success:false,error:"Valid request_id and decision are required"},{status:400});
  const transfer=await env.DB.prepare("SELECT id,requested_by,status FROM payment_transfer_requests WHERE id=?").bind(id).first<{id:number;requested_by:number;status:string}>();
  if(!transfer) return Response.json({success:false,error:"Transfer request not found"},{status:404});
  if(transfer.status!=="pending") return Response.json({success:false,error:"Transfer request is no longer pending"},{status:409});
  if(Number(transfer.requested_by)===session.staffId) return Response.json({success:false,error:"You cannot approve or reject your own transfer request"},{status:403});
  try{
    const results=await env.DB.batch([
      env.DB.prepare("UPDATE payment_transfer_requests SET status=?,approved_by=?,approved_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status='pending' AND requested_by<>?").bind(decision,session.staffId,id,session.staffId),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"payment_transfer."+decision,"payments","payment_transfer",String(id),JSON.stringify({decision,reason}))
    ]);
    if(Number(results[0]?.meta?.changes||0)!==1) return Response.json({success:false,error:"Transfer request was already processed"},{status:409});
    return Response.json({success:true,message:decision==="approved"?"Transfer request approved":"Transfer request rejected"});
  }catch{return Response.json({success:false,error:"Transfer decision could not be saved"},{status:500});}
}
