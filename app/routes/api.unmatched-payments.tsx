import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {boundedStatementRequest,previewPaymentStatement} from "../lib/payment-statement.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.unmatched.view"))return Response.json({success:false,error:"Unmatched payment view permission required"},{status:403});
 const u=new URL(request.url);const status=u.searchParams.get("status")==="assigned_pending"?"assigned_pending":"unmatched";
 const {results}=await env.DB.prepare("SELECT u.*,st.name AS created_by_name FROM unmatched_payments u LEFT JOIN staff st ON st.id=u.created_by WHERE u.status=? ORDER BY u.created_at DESC LIMIT 100").bind(status).all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.unmatched.assign")&&!(hasPermission(s,"payments.unmatched.view")&&hasPermission(s,"payments.create")))return Response.json({success:false,error:"Unmatched payment assignment permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 const b=await boundedStatementRequest(request);
 if(!b)return Response.json({success:false,error:"Invalid or oversized JSON"},{status:400});
 if(b.intent==="preview_statement")return previewPaymentStatement(env,s,request,b);
 if(!hasPermission(s,"payments.unmatched.assign"))return Response.json({success:false,error:"Unmatched payment assignment permission required"},{status:403});
 const id=Number(b?.unmatched_payment_id),invoiceId=Number(b?.invoice_id);
 if(!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(invoiceId)||invoiceId<=0)return Response.json({success:false,error:"Valid unmatched payment and invoice are required"},{status:400});
 const row=await env.DB.prepare("SELECT * FROM unmatched_payments WHERE id=? AND status='unmatched'").bind(id).first<any>();
 if(!row)return Response.json({success:false,error:"Unmatched payment is no longer available"},{status:409});
 const customer=await env.DB.prepare("SELECT id,client_code FROM customers WHERE lower(trim(client_code))=lower(trim(?)) AND archived_at IS NULL").bind(row.entered_customer_code).first<any>();
 if(!customer)return Response.json({success:false,error:"Customer Code is still not matched. Correct the Customer Code before assignment."},{status:409});
 const invoice=await env.DB.prepare("SELECT id,customer_id,amount,status FROM invoices WHERE id=? AND archived_at IS NULL").bind(invoiceId).first<any>();
 if(!invoice||Number(invoice.customer_id)!==Number(customer.id)||invoice.status==="cancelled")return Response.json({success:false,error:"Invoice must belong to the matched customer and be payable"},{status:409});
 const totals=await env.DB.prepare("SELECT COALESCE(SUM(amount+discount_amount),0) AS total FROM payments WHERE invoice_id=? AND payment_status IN ('pending','completed')").bind(invoiceId).first<any>();
 const remaining=Math.max(0,Number(invoice.amount)-Number(totals?.total||0));
 if(Number(row.amount)>remaining+0.00001)return Response.json({success:false,error:"Payment exceeds current invoice balance",remaining},{status:409});
 const paymentId=crypto.randomUUID();
 try{
  const results=await env.DB.batch([
   env.DB.prepare("INSERT INTO payments(invoice_id,customer_id,amount,payment_method,transaction_id,reference,notes,payment_status,entry_by,received_by,entered_customer_code,payer_name,payer_phone) SELECT ?,?,?,?,?,?,?, 'pending',?,NULL,?,?,? WHERE EXISTS(SELECT 1 FROM unmatched_payments WHERE id=? AND status='unmatched')").bind(invoiceId,customer.id,row.amount,row.payment_method,paymentId,row.transaction_reference||null,row.notes||null,row.created_by||s.staffId,row.entered_customer_code,row.payer_name,row.payer_phone,id),
   env.DB.prepare("UPDATE unmatched_payments SET status='assigned_pending',assigned_customer_id=?,assigned_invoice_id=?,assigned_by=?,assigned_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status='unmatched' AND EXISTS(SELECT 1 FROM payments WHERE transaction_id=? AND payment_status='pending' AND invoice_id=? AND customer_id=?)").bind(customer.id,invoiceId,s.staffId,id,paymentId,invoiceId,customer.id),
   env.DB.prepare("UPDATE payment_reference_registry SET source_type='payment',source_id=? WHERE source_type='unmatched_payment' AND source_id=? AND EXISTS(SELECT 1 FROM payments WHERE transaction_id=? AND payment_status='pending')").bind(paymentId,row.receipt_number,paymentId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM unmatched_payments WHERE id=? AND status='assigned_pending' AND assigned_by=?)").bind(s.staffId,"payment.unmatched.assigned","payments","unmatched_payment",String(id),JSON.stringify({status:"unmatched"}),JSON.stringify({status:"assigned_pending",customer_id:customer.id,invoice_id:invoiceId,payment_id:paymentId}),id,s.staffId)
  ]);
  if(Number(results[0]?.meta?.changes||0)!==1 || Number(results[1]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Unmatched payment was already processed or could not be assigned atomically"},{status:409});
  return Response.json({success:true,message:"Matched payment moved to Pending Approval. Invoice will settle only after an authorized approver approves it.",payment_id:paymentId},{status:201});
 }catch{return Response.json({success:false,error:"Payment assignment failed; refresh and verify the unmatched record"},{status:500})}
}
