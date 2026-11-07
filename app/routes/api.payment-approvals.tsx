import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT p.id,p.invoice_id,p.customer_id,p.amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.received_by,p.payer_name,p.payer_phone,p.entered_customer_code,"+
    "c.name AS customer_name,i.invoice_number FROM payments p "+
    "LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id "+
    "WHERE p.payment_status='pending' ORDER BY p.payment_date ASC,p.id ASC LIMIT 100"
  ).all();
  return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}

export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown;
  try { body=await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if(!body || typeof body!=="object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const paymentId=Number(input.payment_id);
  const decision=input.decision==="approve"?"completed":input.decision==="reject"?"rejected":null;
  const reason=typeof input.reason==="string"?input.reason.trim().slice(0,500):"";
  if(!Number.isSafeInteger(paymentId)||paymentId<=0||!decision) return Response.json({success:false,error:"Valid payment_id and decision are required"},{status:400});
  const payment=await env.DB.prepare("SELECT id,invoice_id,received_by,payment_status,amount,payment_method FROM payments WHERE id=?")
    .bind(paymentId).first<{id:number;invoice_id:number;received_by:number|null;payment_status:string;amount:number;payment_method:string}>();
  if(!payment) return Response.json({success:false,error:"Payment not found"},{status:404});
  if(payment.payment_status!=="pending") return Response.json({success:false,error:"Payment is no longer pending"},{status:409});
  if(payment.received_by!==null && Number(payment.received_by)===session.staffId) return Response.json({success:false,error:"You cannot approve or reject a payment you entered"},{status:403});
  try {
    let financeAccountId:number|null=null;
    if(decision==="completed"){
      const account=await env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(payment.payment_method).first<{id:number}>();
      if(!account)return Response.json({success:false,error:"Create an active Finance Account with the same name as the payment method before approving (e.g. cash, bank, bkash, nagad)"},{status:409});
      financeAccountId=account.id;
    }
    const statements=[
      env.DB.prepare("UPDATE payments SET payment_status=?,approved_by=?,approved_at=datetime('now') WHERE id=? AND payment_status='pending' AND (received_by IS NULL OR received_by<>?)")
        .bind(decision,session.staffId,paymentId,session.staffId),
      env.DB.prepare("UPDATE invoices SET status=CASE WHEN (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN 'paid' WHEN (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>0 THEN 'partial' ELSE 'unpaid' END, paid_date=CASE WHEN (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN datetime('now') ELSE NULL END WHERE id=?")
        .bind(payment.invoice_id,payment.invoice_id,payment.invoice_id,payment.invoice_id),
      ...(decision==="completed"&&financeAccountId!==null?[env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) VALUES(?,'in',?,'BDT','customer_payment','payment',?,?,?)")
        .bind(financeAccountId,payment.amount,String(paymentId),"Approved customer payment via "+payment.payment_method,session.staffId)]:[]),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,"payment."+decision,"payments","payment",String(paymentId),JSON.stringify({decision,reason,finance_account_id:financeAccountId}))
    ];
    const results=await env.DB.batch(statements);
    if(Number(results[0]?.meta?.changes||0)!==1) return Response.json({success:false,error:"Payment was already processed; refresh and try again"},{status:409});
    return Response.json({success:true,message:decision==="completed"?"Payment approved":"Payment rejected"},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return Response.json({success:false,error:"Payment decision could not be saved"},{status:500});
  }
}
