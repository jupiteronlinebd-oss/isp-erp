import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";

const privateHeaders={"Cache-Control":"no-store","Vary":"Cookie, Authorization"};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s)return Response.json({success:false,error:"Authentication required"},{status:401,headers:privateHeaders});
 if(!hasPermission(s,"records.delete.approve"))return Response.json({success:false,error:"Archive approval permission required"},{status:403,headers:privateHeaders});
 const admin=s.role==="admin"||s.role==="super_admin";
 const scope=admin?"1=1":STAFF_CUSTOMER_SCOPE_SQL;
 const {results}=await env.DB.prepare(`SELECT d.*,requester.name AS requester_name
  FROM record_deletion_requests d
  LEFT JOIN invoices i ON d.entity_type='invoice' AND i.id=d.entity_id
  LEFT JOIN customers c ON c.id=CASE WHEN d.entity_type='customer' THEN d.entity_id ELSE i.customer_id END
  LEFT JOIN staff requester ON requester.id=d.requested_by
  WHERE d.status='pending' AND d.entity_type IN ('customer','invoice') AND ${scope}
  ORDER BY d.created_at LIMIT 100`).bind(...(admin?[]:[s.staffId])).all();
 return Response.json({success:true,data:results},{headers:privateHeaders});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405,headers:{...privateHeaders,Allow:"POST"}});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid request origin"},{status:403,headers:privateHeaders});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s)return Response.json({success:false,error:"Authentication required"},{status:401,headers:privateHeaders});
 if(!hasPermission(s,"records.delete.approve"))return Response.json({success:false,error:"Archive approval permission required"},{status:403,headers:privateHeaders});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415,headers:privateHeaders});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400,headers:privateHeaders})}
 const id=Number(b?.request_id);const decision=b?.decision==="approve"?"approved":b?.decision==="reject"?"rejected":null;
 if(!Number.isSafeInteger(id)||id<=0||!decision)return Response.json({success:false,error:"Valid request_id and decision required"},{status:400,headers:privateHeaders});
 const admin=s.role==="admin"||s.role==="super_admin";
 const scope=admin?"1=1":STAFF_CUSTOMER_SCOPE_SQL;
 const scopeArgs=admin?[]:[s.staffId];
 const row=await env.DB.prepare(`SELECT d.id,d.entity_type,d.entity_id,d.requested_by,d.status
  FROM record_deletion_requests d
  LEFT JOIN invoices i ON d.entity_type='invoice' AND i.id=d.entity_id
  LEFT JOIN customers c ON c.id=CASE WHEN d.entity_type='customer' THEN d.entity_id ELSE i.customer_id END
  WHERE d.id=? AND d.entity_type IN ('customer','invoice') AND ${scope}`).bind(id,...scopeArgs).first<any>();
 if(!row)return Response.json({success:false,error:"Request not found"},{status:404,headers:privateHeaders});
 if(row.status!=="pending")return Response.json({success:false,error:"Request already reviewed"},{status:409,headers:privateHeaders});
 if(Number(row.requested_by)===s.staffId)return Response.json({success:false,error:"Requester cannot approve their own archive request"},{status:403,headers:privateHeaders});
 const table=row.entity_type==="customer"?"customers":"invoices";
 const customerId=row.entity_type==="customer"?"target.id":"target.customer_id";
 if(decision==="approved"&&row.entity_type==="invoice"){
  const pending=await env.DB.prepare("SELECT COUNT(*) AS n FROM payments WHERE invoice_id=? AND lower(payment_status)='pending'").bind(row.entity_id).first<{n:number}>();
  if(Number(pending?.n||0)>0)return Response.json({success:false,error:"Invoice has pending payments; resolve them before archiving"},{status:409,headers:privateHeaders});
 }
 const archiveGuard=decision==="approved"?" AND target.archived_at IS NULL"+(row.entity_type==="invoice"?" AND NOT EXISTS(SELECT 1 FROM payments pending WHERE pending.invoice_id=target.id AND lower(pending.payment_status)='pending')":""):"";
 try{
  // Claim pending state FIRST, rechecking target ownership and payment guards
  // inside the transaction. Every later write depends on the preceding change;
  // a losing approval/rejection race cannot archive a record or append an audit.
  const statements=[env.DB.prepare(`UPDATE record_deletion_requests
   SET status=?,reviewed_by=?,reviewed_at=datetime('now')
   WHERE id=? AND status='pending' AND requested_by<>? AND entity_type=? AND entity_id=?
    AND EXISTS(SELECT 1 FROM ${table} target JOIN customers c ON c.id=${customerId}
     WHERE target.id=? AND ${scope}${archiveGuard})`)
   .bind(decision,s.staffId,id,s.staffId,row.entity_type,row.entity_id,row.entity_id,...scopeArgs)];
  if(decision==="approved")statements.push(env.DB.prepare(`UPDATE ${table} SET archived_at=datetime('now')
   WHERE id=? AND archived_at IS NULL AND changes()=1`).bind(row.entity_id));
  statements.push(env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
   SELECT ?,?,'records',?,?,? WHERE changes()=1`)
   .bind(s.staffId,"record.archive."+decision,row.entity_type,String(row.entity_id),JSON.stringify({request_id:id,decision})));
  const results=await env.DB.batch(statements);
  if(Number(results[0]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Request was already processed or record changed"},{status:409,headers:privateHeaders});
  return Response.json({success:true,message:decision==="approved"?"Record archived (not permanently deleted)":"Archive request rejected"},{headers:privateHeaders});
 }catch{return Response.json({success:false,error:"Archive decision could not be saved"},{status:500,headers:privateHeaders})}
}
