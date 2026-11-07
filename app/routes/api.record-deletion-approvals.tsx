import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"records.delete.approve"))return Response.json({success:false,error:"Archive approval permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT d.*,s.name AS requester_name FROM record_deletion_requests d LEFT JOIN staff s ON s.id=d.requested_by WHERE d.status='pending' ORDER BY d.created_at LIMIT 100").all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"records.delete.approve"))return Response.json({success:false,error:"Archive approval permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 const id=Number(b?.request_id);const decision=b?.decision==="approve"?"approved":b?.decision==="reject"?"rejected":null;
 if(!Number.isSafeInteger(id)||id<=0||!decision)return Response.json({success:false,error:"Valid request_id and decision required"},{status:400});
 const row=await env.DB.prepare("SELECT id,entity_type,entity_id,requested_by,status FROM record_deletion_requests WHERE id=?").bind(id).first<any>();
 if(!row)return Response.json({success:false,error:"Request not found"},{status:404});
 if(row.status!=="pending")return Response.json({success:false,error:"Request already reviewed"},{status:409});
 if(Number(row.requested_by)===s.staffId)return Response.json({success:false,error:"Requester cannot approve their own archive request"},{status:403});
 const table=row.entity_type==="customer"?"customers":"invoices";
 if(decision==="approved"&&row.entity_type==="invoice"){
  const pending=await env.DB.prepare("SELECT COUNT(*) AS n FROM payments WHERE invoice_id=? AND payment_status='pending'").bind(row.entity_id).first<{n:number}>();
  if(Number(pending?.n||0)>0)return Response.json({success:false,error:"Invoice has pending payments; resolve them before archiving"},{status:409});
 }
 try{
  const statements=[];
  if(decision==="approved")statements.push(env.DB.prepare("UPDATE "+table+" SET archived_at=datetime('now') WHERE id=? AND archived_at IS NULL").bind(row.entity_id));
  statements.push(env.DB.prepare("UPDATE record_deletion_requests SET status=?,reviewed_by=?,reviewed_at=datetime('now') WHERE id=? AND status='pending' AND requested_by<>?").bind(decision,s.staffId,id,s.staffId));
  statements.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(s.staffId,"record.archive."+decision,"records",row.entity_type,String(row.entity_id),JSON.stringify({request_id:id,decision})));
  const results=await env.DB.batch(statements);
  const changed=Number(results[decision==="approved"?1:0]?.meta?.changes||0);
  if(changed!==1)return Response.json({success:false,error:"Request was already processed or record changed"},{status:409});
  return Response.json({success:true,message:decision==="approved"?"Record archived (not permanently deleted)":"Archive request rejected"});
 }catch{return Response.json({success:false,error:"Archive decision could not be saved"},{status:500})}
}
