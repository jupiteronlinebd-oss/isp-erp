import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";

const privateHeaders={"Cache-Control":"no-store","Vary":"Cookie, Authorization"};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s)return Response.json({success:false,error:"Authentication required"},{status:401,headers:privateHeaders});
 if(!hasPermission(s,"records.delete.request")&&!hasPermission(s,"records.delete.approve"))return Response.json({success:false,error:"Archive request permission required"},{status:403,headers:privateHeaders});
 const admin=s.role==="admin"||s.role==="super_admin";
 const scope=admin?"1=1":STAFF_CUSTOMER_SCOPE_SQL;
 const {results}=await env.DB.prepare(`SELECT d.*,requester.name AS requester_name,reviewer.name AS reviewer_name
  FROM record_deletion_requests d
  LEFT JOIN invoices i ON d.entity_type='invoice' AND i.id=d.entity_id
  LEFT JOIN customers c ON c.id=CASE WHEN d.entity_type='customer' THEN d.entity_id ELSE i.customer_id END
  LEFT JOIN staff requester ON requester.id=d.requested_by LEFT JOIN staff reviewer ON reviewer.id=d.reviewed_by
  WHERE d.entity_type IN ('customer','invoice') AND ${scope}
  ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END,d.created_at DESC LIMIT 200`)
  .bind(...(admin?[]:[s.staffId])).all();
 return Response.json({success:true,data:results},{headers:privateHeaders});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405,headers:{...privateHeaders,Allow:"POST"}});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid request origin"},{status:403,headers:privateHeaders});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s)return Response.json({success:false,error:"Authentication required"},{status:401,headers:privateHeaders});
 if(!hasPermission(s,"records.delete.request"))return Response.json({success:false,error:"Archive request permission required"},{status:403,headers:privateHeaders});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415,headers:privateHeaders});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400,headers:privateHeaders})}
 const type=b?.entity_type;const id=Number(b?.entity_id);const reason=typeof b?.reason==="string"?b.reason.trim().slice(0,500):"";
 if(!["customer","invoice"].includes(type)||!Number.isSafeInteger(id)||id<=0||!reason)return Response.json({success:false,error:"Select a valid customer/invoice and provide a reason"},{status:400,headers:privateHeaders});
 const table=type==="customer"?"customers":"invoices";
 const customerId=type==="customer"?"target.id":"target.customer_id";
 const admin=s.role==="admin"||s.role==="super_admin";
 const scope=admin?"1=1":STAFF_CUSTOMER_SCOPE_SQL;
 const scopeArgs=admin?[]:[s.staffId];
 const row=await env.DB.prepare(`SELECT target.id,target.archived_at FROM ${table} target
  JOIN customers c ON c.id=${customerId} WHERE target.id=? AND ${scope}`)
  .bind(id,...scopeArgs).first<{id:number;archived_at:string|null}>();
 if(!row)return Response.json({success:false,error:"Record not found"},{status:404,headers:privateHeaders});
 if(row.archived_at)return Response.json({success:false,error:"Record is already archived"},{status:409,headers:privateHeaders});
 try{
  // Recheck ownership and target state at the write. Insert and audit commit or
  // roll back together; no request survives a failed audit write.
  const results=await env.DB.batch([
   env.DB.prepare(`INSERT INTO record_deletion_requests(entity_type,entity_id,reason,requested_by)
    SELECT ?,target.id,?,? FROM ${table} target JOIN customers c ON c.id=${customerId}
    WHERE target.id=? AND target.archived_at IS NULL AND ${scope}`)
    .bind(type,reason,s.staffId,id,...scopeArgs),
   env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    SELECT ?,'record.archive.request','records',?,?,json_object('reason',?,'request_id',last_insert_rowid())
    WHERE changes()=1`).bind(s.staffId,type,String(id),reason)
  ]);
  if(Number(results[0]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Record changed or is no longer available"},{status:409,headers:privateHeaders});
  return Response.json({success:true,message:"Archive request submitted for independent approval"},{status:201,headers:privateHeaders});
 }catch(error){
  const duplicate=error instanceof Error&&/UNIQUE constraint/i.test(error.message);
  return Response.json({success:false,error:duplicate?"A pending request already exists":"Archive request could not be saved"},{status:duplicate?409:500,headers:privateHeaders});
 }
}
