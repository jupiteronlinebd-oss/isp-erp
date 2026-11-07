import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||(!hasPermission(s,"records.delete.request")&&!hasPermission(s,"records.delete.approve")))return Response.json({success:false,error:"Archive request permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT d.*,s.name AS requester_name,r.name AS reviewer_name FROM record_deletion_requests d LEFT JOIN staff s ON s.id=d.requested_by LEFT JOIN staff r ON r.id=d.reviewed_by ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END,d.created_at DESC LIMIT 200").all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"records.delete.request"))return Response.json({success:false,error:"Archive request permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 const type=b?.entity_type;const id=Number(b?.entity_id);const reason=typeof b?.reason==="string"?b.reason.trim().slice(0,500):"";
 if(!["customer","invoice"].includes(type)||!Number.isSafeInteger(id)||id<=0||!reason)return Response.json({success:false,error:"Select a valid customer/invoice and provide a reason"},{status:400});
 const table=type==="customer"?"customers":"invoices";
 const row=await env.DB.prepare("SELECT id,archived_at FROM "+table+" WHERE id=?").bind(id).first<{id:number;archived_at:string|null}>();
 if(!row)return Response.json({success:false,error:"Record not found"},{status:404});
 if(row.archived_at)return Response.json({success:false,error:"Record is already archived"},{status:409});
 try{
  const result=await env.DB.prepare("INSERT INTO record_deletion_requests(entity_type,entity_id,reason,requested_by) VALUES(?,?,?,?)").bind(type,id,reason,s.staffId).run();
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(s.staffId,"record.archive.request","records",type,String(id),JSON.stringify({reason,request_id:result.meta.last_row_id})).run();
  return Response.json({success:true,message:"Archive request submitted for independent approval"},{status:201});
 }catch{return Response.json({success:false,error:"A pending request may already exist"},{status:409})}
}
