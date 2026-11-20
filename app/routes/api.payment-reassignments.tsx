import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.reassign.approve"))return Response.json({success:false,error:"Reassignment review permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT r.*,p.payment_method,p.payment_date,c1.name AS source_customer_name,c2.name AS target_customer_name,i1.invoice_number AS source_invoice_number,i2.invoice_number AS target_invoice_number FROM payment_reassignment_requests r JOIN payments p ON p.id=r.payment_id JOIN customers c1 ON c1.id=r.source_customer_id JOIN customers c2 ON c2.id=r.target_customer_id JOIN invoices i1 ON i1.id=r.source_invoice_id JOIN invoices i2 ON i2.id=r.target_invoice_id WHERE r.status='pending' ORDER BY r.created_at ASC LIMIT 100").all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.reassign.request"))return Response.json({success:false,error:"Payment reassignment request permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 const paymentId=Number(b?.payment_id),targetInvoiceId=Number(b?.target_invoice_id),reason=typeof b?.reason==="string"?b.reason.trim().slice(0,500):"";
 if(!Number.isSafeInteger(paymentId)||paymentId<=0||!Number.isSafeInteger(targetInvoiceId)||targetInvoiceId<=0||reason.length<5)return Response.json({success:false,error:"Valid payment, target invoice and reason (at least 5 characters) are required"},{status:400});
 const p=await env.DB.prepare("SELECT id,invoice_id,customer_id,amount,discount_amount,payment_status FROM payments WHERE id=?").bind(paymentId).first<any>();
 if(!p||p.payment_status!=="completed")return Response.json({success:false,error:"Only completed payments can be reassigned"},{status:409});
 const target=await env.DB.prepare("SELECT id,customer_id,amount,status FROM invoices WHERE id=? AND archived_at IS NULL").bind(targetInvoiceId).first<any>();
 if(!target||Number(target.customer_id)===Number(p.customer_id)||target.status==="cancelled")return Response.json({success:false,error:"Select an active invoice belonging to a different customer"},{status:409});
 const reserved=await env.DB.prepare("SELECT COALESCE(SUM(amount+discount_amount),0) AS total FROM payments WHERE invoice_id=? AND payment_status IN ('completed','pending')").bind(targetInvoiceId).first<any>();
 if(Number(target.amount)-Number(reserved?.total||0)+0.00001<Number(p.amount)+Number(p.discount_amount||0))return Response.json({success:false,error:"Target invoice balance is insufficient for this payment and its discount"},{status:409});
 const requestNumber="PRA-"+crypto.randomUUID().slice(0,12).toUpperCase();
 try{
  const results=await env.DB.batch([
   env.DB.prepare("INSERT INTO payment_reassignment_requests(request_number,payment_id,source_customer_id,source_invoice_id,target_customer_id,target_invoice_id,amount,reason,requested_by) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed') AND NOT EXISTS(SELECT 1 FROM payment_reassignment_requests WHERE payment_id=? AND status='pending')").bind(requestNumber,paymentId,p.customer_id,p.invoice_id,target.customer_id,targetInvoiceId,p.amount,reason,s.staffId,paymentId,paymentId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payment_reassignment_requests WHERE request_number=? AND status='pending')").bind(s.staffId,"payment.reassignment.requested","payments","payment_reassignment",requestNumber,JSON.stringify({payment_id:paymentId,source_invoice_id:p.invoice_id,target_invoice_id:targetInvoiceId,amount:p.amount,reason}),requestNumber)
  ]);
  if(Number(results[0]?.meta?.changes||0)!==1)return Response.json({success:false,error:"A pending reassignment already exists or the payment changed. No request was created."},{status:409});
  return Response.json({success:true,request_number:requestNumber,message:"Reassignment request submitted for independent approval"},{status:201});
 }catch{return Response.json({success:false,error:"Reassignment request could not be saved"},{status:409})}
}
