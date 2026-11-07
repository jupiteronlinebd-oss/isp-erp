import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:import("react-router").LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session||!hasPermission(session,"payments.view"))return Response.json({success:false,error:"Payment view permission required"},{status:403});
 const {results:payments}=await env.DB.prepare("SELECT p.id,p.amount,p.payment_date,p.payment_method,p.reference,c.name customer_name,c.client_code FROM payments p JOIN customers c ON c.id=p.customer_id WHERE p.payment_status='completed' ORDER BY p.payment_date DESC,p.id DESC LIMIT 200").all();
 const {results:invoices}=await env.DB.prepare("SELECT i.id,i.customer_id,i.invoice_number,i.amount,i.status,c.name customer_name,c.client_code,MAX(0,i.amount-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0)) remaining FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ORDER BY i.due_date ASC LIMIT 500").all();
 return Response.json({success:true,payments,invoices},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv; const session=await getStaffSession(env,request);
 if(!session||!hasPermission(session,"payments.transfer.request"))return Response.json({success:false,error:"Payment reassignment request permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 let body:unknown;try{body=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 if(!body||typeof body!=="object"||Array.isArray(body))return Response.json({success:false,error:"Invalid request body"},{status:400});
 const x=body as Record<string,unknown>;const paymentId=Number(x.payment_id);
 const code=typeof x.target_customer_code==="string"?x.target_customer_code.trim().slice(0,80):"";
 const invoiceId=Number(x.target_invoice_id);const reason=typeof x.reason==="string"?x.reason.trim().slice(0,500):"";
 if(!Number.isSafeInteger(paymentId)||paymentId<=0||!code||!Number.isSafeInteger(invoiceId)||invoiceId<=0||!reason)return Response.json({success:false,error:"Payment, target Customer Code, target invoice and reason are required"},{status:400});
 const payment=await env.DB.prepare("SELECT id,customer_id,amount,payment_status FROM payments WHERE id=?").bind(paymentId).first<{id:number;customer_id:number;amount:number;payment_status:string}>();
 if(!payment)return Response.json({success:false,error:"Payment not found"},{status:404});
 if(payment.payment_status!=="completed")return Response.json({success:false,error:"Only an approved, completed payment can be reassigned"},{status:409});
 const target=await env.DB.prepare("SELECT id FROM customers WHERE client_code=? COLLATE NOCASE AND archived_at IS NULL").bind(code).first<{id:number}>();
 if(!target)return Response.json({success:false,error:"Target Customer Code not found"},{status:404});
 if(Number(target.id)===Number(payment.customer_id))return Response.json({success:false,error:"Payment already belongs to this customer"},{status:409});
 const invoice=await env.DB.prepare("SELECT id,customer_id,amount,status FROM invoices WHERE id=? AND customer_id=? AND archived_at IS NULL").bind(invoiceId,target.id).first<{id:number;customer_id:number;amount:number;status:string}>();
 if(!invoice||invoice.status==="cancelled")return Response.json({success:false,error:"Select a valid, active invoice belonging to the target customer"},{status:409});
 const paid=await env.DB.prepare("SELECT COALESCE(SUM(amount),0) total FROM payments WHERE invoice_id=? AND payment_status='completed'").bind(invoiceId).first<{total:number}>();
 const remaining=Math.max(0,Number(invoice.amount)-Number(paid?.total||0));
 if(Number(payment.amount)>remaining+0.00001)return Response.json({success:false,error:"Target invoice balance is smaller than this payment",remaining},{status:409});
 const requestNumber="PRA-"+new Date().getFullYear()+"-"+crypto.randomUUID().slice(0,10).toUpperCase();
 try{
  await env.DB.batch([
   env.DB.prepare("INSERT INTO payment_reassignment_requests(request_number,payment_id,from_customer_id,to_customer_id,to_invoice_id,amount,reason,requested_by) VALUES(?,?,?,?,?,?,?,?)").bind(requestNumber,paymentId,payment.customer_id,target.id,invoiceId,payment.amount,reason,session.staffId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"payment.reassignment.requested","payments","payment_reassignment",requestNumber,JSON.stringify({payment_id:paymentId,from_customer_id:payment.customer_id,to_customer_id:target.id,to_invoice_id:invoiceId,amount:payment.amount,reason}))
  ]);
  return Response.json({success:true,request_number:requestNumber,message:"Payment reassignment sent for independent approval"},{status:201});
 }catch{return Response.json({success:false,error:"Reassignment request could not be saved"},{status:500});}
}
