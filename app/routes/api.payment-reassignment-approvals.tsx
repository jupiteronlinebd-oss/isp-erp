import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session||!hasPermission(session,"payments.transfer.approve"))return Response.json({success:false,error:"Payment transfer approval permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT r.*,p.transaction_id,p.payment_method,p.reference,c1.name from_customer_name,c2.name to_customer_name,i.invoice_number FROM payment_reassignment_requests r JOIN payments p ON p.id=r.payment_id JOIN customers c1 ON c1.id=r.from_customer_id JOIN customers c2 ON c2.id=r.to_customer_id JOIN invoices i ON i.id=r.to_invoice_id WHERE r.status='pending' ORDER BY r.created_at ASC LIMIT 100").all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session||!hasPermission(session,"payments.transfer.approve"))return Response.json({success:false,error:"Payment transfer approval permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 let body:unknown;try{body=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 if(!body||typeof body!=="object"||Array.isArray(body))return Response.json({success:false,error:"Invalid request body"},{status:400});
 const x=body as Record<string,unknown>;const id=Number(x.request_id);
 const decision=x.decision==="approve"?"approved":x.decision==="reject"?"rejected":null;
 const reason=typeof x.reason==="string"?x.reason.trim().slice(0,500):"";
 if(!Number.isSafeInteger(id)||id<=0||!decision)return Response.json({success:false,error:"Valid request_id and decision are required"},{status:400});
 const r=await env.DB.prepare("SELECT * FROM payment_reassignment_requests WHERE id=?").bind(id).first<any>();
 if(!r)return Response.json({success:false,error:"Reassignment request not found"},{status:404});
 if(r.status!=="pending")return Response.json({success:false,error:"Reassignment request is no longer pending"},{status:409});
 if(Number(r.requested_by)===session.staffId)return Response.json({success:false,error:"You cannot approve or reject your own request"},{status:403});
 try{
  if(decision==="rejected"){
   const results=await env.DB.batch([
    env.DB.prepare("UPDATE payment_reassignment_requests SET status='rejected',approved_by=?,approved_at=datetime('now') WHERE id=? AND status='pending' AND requested_by<>?").bind(session.staffId,id,session.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"payment.reassignment.rejected","payments","payment_reassignment",String(id),JSON.stringify({reason}))
   ]);
   if(Number(results[0]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Request was already processed"},{status:409});
   return Response.json({success:true,message:"Reassignment rejected"});
  }
  const targetInvoice=await env.DB.prepare("SELECT amount,status,customer_id FROM invoices WHERE id=?").bind(r.to_invoice_id).first<any>();
  if(!targetInvoice||Number(targetInvoice.customer_id)!==Number(r.to_customer_id)||targetInvoice.status==="cancelled")return Response.json({success:false,error:"Target invoice is no longer valid"},{status:409});
  const paid=await env.DB.prepare("SELECT COALESCE(SUM(amount),0) total FROM payments WHERE invoice_id=? AND payment_status='completed'").bind(r.to_invoice_id).first<{total:number}>();
  if(Number(r.amount)>Math.max(0,Number(targetInvoice.amount)-Number(paid?.total||0))+0.00001)return Response.json({success:false,error:"Target invoice no longer has enough balance"},{status:409});
  const newTransactionId=crypto.randomUUID();
  const results=await env.DB.batch([
   env.DB.prepare("UPDATE payments SET payment_status='transferred' WHERE id=? AND payment_status='completed' AND EXISTS(SELECT 1 FROM payment_reassignment_requests WHERE id=? AND status='pending' AND requested_by<>?)").bind(r.payment_id,id,session.staffId),
   env.DB.prepare("INSERT INTO payments(invoice_id,customer_id,amount,payment_method,transaction_id,notes,payment_status,received_by,approved_by,approved_at,payer_name,payer_phone,entered_customer_code) SELECT ?,?,amount,payment_method,?,COALESCE(notes,'') || ' [Reassigned from payment #' || id || ']', 'completed',received_by,?,datetime('now'),payer_name,payer_phone,(SELECT client_code FROM customers WHERE id=?) FROM payments WHERE id=? AND payment_status='transferred' AND EXISTS(SELECT 1 FROM payment_reassignment_requests WHERE id=? AND status='pending' AND requested_by<>?)").bind(r.to_invoice_id,r.to_customer_id,newTransactionId,session.staffId,r.to_customer_id,r.payment_id,id,session.staffId),
   env.DB.prepare("UPDATE payment_reassignment_requests SET status='approved',approved_by=?,approved_at=datetime('now') WHERE id=? AND status='pending' AND requested_by<>? AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='transferred')").bind(session.staffId,id,session.staffId,r.payment_id),
   env.DB.prepare("UPDATE invoices SET status=CASE WHEN (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=invoices.id AND payment_status='completed')>=amount THEN 'paid' WHEN (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=invoices.id AND payment_status='completed')>0 THEN 'partial' ELSE 'unpaid' END,paid_date=CASE WHEN (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=invoices.id AND payment_status='completed')>=amount THEN datetime('now') ELSE NULL END WHERE id IN (SELECT invoice_id FROM payments WHERE id=?) OR id=?").bind(r.payment_id,r.to_invoice_id),
  ]);
  if(Number(results[1]?.meta?.changes||0)!==1||Number(results[2]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Payment could not be reassigned; refresh and inspect the request before retrying"},{status:409});
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,?,?,?,?,?)").bind(session.staffId,"payment.reassignment.approved","payments","payment_reassignment",String(id),JSON.stringify({payment_id:r.payment_id,from_customer_id:r.from_customer_id}),JSON.stringify({new_transaction_id:newTransactionId,to_customer_id:r.to_customer_id,to_invoice_id:r.to_invoice_id,amount:r.amount,reason})).run();
  return Response.json({success:true,message:"Payment reassigned. Original receipt retained, old invoice reversed and target invoice settled.",new_transaction_id:newTransactionId},{headers:{"Cache-Control":"no-store"}});
 }catch{return Response.json({success:false,error:"Reassignment decision failed; transaction was not confirmed"},{status:500});}
}
