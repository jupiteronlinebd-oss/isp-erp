import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session||!hasPermission(session,"payments.unmatched.view"))return Response.json({success:false,error:"Unmatched payment view permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT u.*,s.name received_by_name FROM unmatched_payments u LEFT JOIN staff s ON s.id=u.received_by WHERE u.payment_status='unmatched' ORDER BY u.created_at ASC LIMIT 200").all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session||!hasPermission(session,"payments.unmatched.assign"))return Response.json({success:false,error:"Unmatched payment assignment permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 let body:unknown;try{body=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 if(!body||typeof body!=="object"||Array.isArray(body))return Response.json({success:false,error:"Invalid request body"},{status:400});
 const x=body as Record<string,unknown>;const id=Number(x.unmatched_payment_id);
 const code=typeof x.customer_code==="string"?x.customer_code.trim().slice(0,80):"";
 const invoiceId=Number(x.invoice_id);const reason=typeof x.reason==="string"?x.reason.trim().slice(0,500):"";
 if(!Number.isSafeInteger(id)||id<=0||!code||!Number.isSafeInteger(invoiceId)||invoiceId<=0||!reason)return Response.json({success:false,error:"Unmatched payment, target Customer Code, invoice and reason are required"},{status:400});
 const unmatched=await env.DB.prepare("SELECT * FROM unmatched_payments WHERE id=? AND payment_status='unmatched'").bind(id).first<any>();
 if(!unmatched)return Response.json({success:false,error:"Unmatched payment not found or already assigned"},{status:404});
 const customer=await env.DB.prepare("SELECT id FROM customers WHERE client_code=? COLLATE NOCASE AND archived_at IS NULL").bind(code).first<{id:number}>();
 if(!customer)return Response.json({success:false,error:"Target Customer Code not found"},{status:404});
 const invoice=await env.DB.prepare("SELECT id,customer_id,amount,status FROM invoices WHERE id=? AND customer_id=? AND archived_at IS NULL").bind(invoiceId,customer.id).first<any>();
 if(!invoice||invoice.status==="cancelled")return Response.json({success:false,error:"Invoice must belong to the selected customer and be active"},{status:409});
 const paid=await env.DB.prepare("SELECT COALESCE(SUM(amount),0) total FROM payments WHERE invoice_id=? AND payment_status IN ('completed','pending')").bind(invoiceId).first<{total:number}>();
 const remaining=Math.max(0,Number(invoice.amount)-Number(paid?.total||0));
 if(Number(unmatched.amount)>remaining+0.00001)return Response.json({success:false,error:"Invoice balance is smaller than unmatched payment amount",remaining},{status:409});
 try{
  const results=await env.DB.batch([
   env.DB.prepare("UPDATE unmatched_payments SET payment_status='transferred',assigned_customer_id=?,assigned_invoice_id=? WHERE id=? AND payment_status='unmatched'").bind(customer.id,invoiceId,id),
   env.DB.prepare("INSERT INTO payments(invoice_id,customer_id,amount,payment_method,transaction_id,reference,notes,payment_status,received_by,payer_name,payer_phone,entered_customer_code) SELECT ?,?,amount,payment_method,transaction_id,reference,COALESCE(notes,'') || ' [Matched from unmatched receipt ' || receipt_number || ']', 'pending',received_by,payer_name,payer_phone,? FROM unmatched_payments WHERE id=? AND payment_status='transferred' AND assigned_customer_id=? AND assigned_invoice_id=? AND NOT EXISTS(SELECT 1 FROM payments WHERE transaction_id=unmatched_payments.transaction_id)").bind(invoiceId,customer.id,code,id,customer.id,invoiceId),
   env.DB.prepare("UPDATE payment_reference_registry SET payment_kind='matched',payment_id=(SELECT id FROM payments WHERE transaction_id=(SELECT transaction_id FROM unmatched_payments WHERE id=?)) WHERE reference=(SELECT reference FROM unmatched_payments WHERE id=?) AND payment_kind='unmatched'").bind(id,id),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"payment.unmatched.assigned","payments","unmatched_payment",String(id),JSON.stringify({customer_id:customer.id,invoice_id:invoiceId,customer_code:code,amount:unmatched.amount,reason}))
  ]);
  if(Number(results[1]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Payment was already assigned or could not be matched"},{status:409});
  return Response.json({success:true,message:"Unmatched payment matched to customer and invoice; it is now Pending independent approval"},{status:200,headers:{"Cache-Control":"no-store"}});
 }catch{return Response.json({success:false,error:"Unmatched payment assignment failed"},{status:500});}
}
