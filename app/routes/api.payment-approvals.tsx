import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {getPaymentSettlementScope,PaymentSettlementEngine,SettlementError} from "../lib/payment-settlement.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve") || !hasPermission(session,"payment.approve_settlement")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT p.id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.entry_by,p.received_by,"+
    "c.name AS customer_name,i.invoice_number FROM payments p "+
    "LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id "+
    "WHERE p.payment_status='pending' ORDER BY p.payment_date ASC,p.id ASC LIMIT 100"
  ).all();
  // Historical approval endpoint remains active, but must not leak other branches.
  const scoped=[];
  for(const p of results){
    const scope=await getPaymentSettlementScope(env.DB,Number(p.customer_id),session);
    if(scope.allowed)scoped.push(p);
  }
  return Response.json({success:true,data:scoped},{headers:{"Cache-Control":"no-store"}});
}

export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Same-origin request required"},{status:403});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown;
  try { body=await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if(!body || typeof body!=="object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const rawIds=Array.isArray(input.payment_ids)?input.payment_ids:null;
  // Route assigned unmatched receipts through the canonical engine. Keep
  // ordinary legacy bulk approval atomic; do not partially approve a mixed batch.
  const candidateIds=rawIds?rawIds.map(Number):[Number(input.payment_id)];
  if(candidateIds.length>0&&candidateIds.length<=100&&candidateIds.every(id=>Number.isSafeInteger(id)&&id>0)){
    const assigned=await env.DB.prepare("SELECT DISTINCT p.id FROM payments p JOIN payment_reference_registry r ON r.source_type='payment' AND r.source_id=p.transaction_id JOIN unmatched_payments u ON lower(trim(u.transaction_reference))=r.normalized_reference WHERE p.id IN ("+candidateIds.map(()=>"?").join(",")+") AND u.status='assigned_pending' AND u.assigned_customer_id=p.customer_id AND u.assigned_invoice_id=p.invoice_id").bind(...candidateIds).all<{id:number}>();
    if(assigned.results.length){
      if(candidateIds.length!==1)return Response.json({success:false,error:"Approve assigned unmatched receipts individually; no payments changed."},{status:409});
      if(input.decision!=="approve")return Response.json({success:false,error:"Assigned unmatched receipt requires settlement review for rejection."},{status:409});
      try{
        const result=await PaymentSettlementEngine.executeFinalSettlement(env.DB,candidateIds[0],session);
        return Response.json({success:true,message:"Payment approved; router renewal requires authenticated ACK.",...result},{headers:{"Cache-Control":"no-store"}});
      }catch(error){
        if(error instanceof SettlementError)return Response.json({success:false,error:error.message},{status:error.status});
        return Response.json({success:false,error:"Settlement could not be confirmed; review payment state before retrying"},{status:503});
      }
    }
  }

  if(rawIds){
    const ids=rawIds.map(Number);
    if(ids.length<1||ids.length>100||ids.some((id)=>!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)
      return Response.json({success:false,error:"Select between 1 and 100 unique valid payments"},{status:400});
    const decision=input.decision==="approve"?"completed":input.decision==="reject"?"rejected":null;
    if(!decision)return Response.json({success:false,error:"Valid decision is required"},{status:400});
    const placeholders=ids.map(()=>"?").join(",");
    const rows=await env.DB.prepare("SELECT id,invoice_id,customer_id,entry_by,received_by,(amount+advance_amount) AS amount,discount_amount,payment_method,payment_status FROM payments WHERE id IN ("+placeholders+")").bind(...ids).all<{id:number;invoice_id:number;customer_id:number;entry_by:number|null;received_by:number|null;amount:number;discount_amount:number;payment_method:string;payment_status:string}>();
    if(rows.results.length!==ids.length||rows.results.some(p=>p.payment_status!=="pending"))
      return Response.json({success:false,error:"One or more selected payments are no longer pending. Refresh and select again."},{status:409});
    // Fail the entire batch before any write if even one payment is outside scope.
    for(const p of rows.results){
      if(!(await getPaymentSettlementScope(env.DB,p.customer_id,session)).allowed)
        return Response.json({success:false,error:"Payment outside assigned Branch / POP"},{status:403});
    }
    if(rows.results.some(p=>p.entry_by!==null&&Number(p.entry_by)===session.staffId))
      return Response.json({success:false,error:"You cannot approve or reject a payment you entered"},{status:403});
    try {
      const accountIds=new Map<string,number>();
      if(decision==="completed"){
        for(const method of [...new Set(rows.results.map(p=>p.payment_method.toLowerCase()))]){
          const account=await env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(method).first<{id:number}>();
          if(!account)return Response.json({success:false,error:"Create an active Finance Account for payment method: "+method},{status:409});
          accountIds.set(method,account.id);
        }
      }
      const invoiceIds=[...new Set(rows.results.map(p=>p.invoice_id))];
      const statements:any[]=[];
      statements.push(env.DB.prepare("UPDATE payments SET payment_status=?,approved_by=?,approved_at=datetime('now') WHERE id IN ("+placeholders+") AND payment_status='pending' AND (entry_by IS NULL OR entry_by<>?) AND (SELECT COUNT(*) FROM payments WHERE id IN ("+placeholders+") AND payment_status='pending' AND (entry_by IS NULL OR entry_by<>?))=?")
        .bind(decision,session.staffId,...ids,session.staffId,...ids,session.staffId,ids.length));
      if(decision==="completed") for(const invoiceId of invoiceIds) statements.push(env.DB.prepare("UPDATE invoices SET status=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN 'paid' WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>0 THEN 'partial' ELSE 'unpaid' END,paid_date=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN datetime('now') ELSE NULL END WHERE id=? AND EXISTS(SELECT 1 FROM payments WHERE invoice_id=? AND id IN ("+placeholders+") AND payment_status='completed' AND approved_by=?)").bind(invoiceId,invoiceId,invoiceId,invoiceId,invoiceId,...ids,session.staffId));
      for(const p of rows.results){
        if(decision==="completed") statements.push(env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'in',?,'BDT','customer_payment','payment',?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment' AND reference_id=? AND entry_type='customer_payment')").bind(accountIds.get(p.payment_method.toLowerCase()),p.amount,String(p.id),"Approved customer payment via "+p.payment_method,session.staffId,p.id,session.staffId,String(p.id)));
        statements.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?, ?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status=? AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs WHERE actor_staff_id=? AND action=? AND module='payments' AND entity_type='payment' AND entity_id=?)").bind(session.staffId,"payment."+decision,"payments","payment",String(p.id),JSON.stringify({decision,batch:true,selected_count:ids.length,reason:typeof input.reason==="string"?input.reason.slice(0,500):null}),p.id,decision,session.staffId,session.staffId,"payment."+decision,String(p.id)));
      }
      const results=await env.DB.batch(statements);
      if(Number(results[0]?.meta?.changes||0)!==ids.length)
        return Response.json({success:false,error:"Selected payments changed before approval; no batch changes were committed. Refresh and retry."},{status:409});
      return Response.json({success:true,message:ids.length+" selected payment(s) "+(decision==="completed"?"approved":"rejected")},{headers:{"Cache-Control":"no-store"}});
    } catch {
      return Response.json({success:false,error:"Bulk payment decision could not be fully recorded. Contact an administrator before retrying."},{status:500});
    }
  }
  const paymentId=Number(input.payment_id);
  const decision=input.decision==="approve"?"completed":input.decision==="reject"?"rejected":null;
  const reason=typeof input.reason==="string"?input.reason.trim().slice(0,500):"";
  if(!Number.isSafeInteger(paymentId)||paymentId<=0||!decision) return Response.json({success:false,error:"Valid payment_id and decision are required"},{status:400});
  const payment=await env.DB.prepare("SELECT id,invoice_id,customer_id,entry_by,received_by,payment_status,(amount+advance_amount) AS amount,discount_amount,payment_method FROM payments WHERE id=?")
    .bind(paymentId).first<{id:number;invoice_id:number;customer_id:number;entry_by:number|null;received_by:number|null;payment_status:string;amount:number;discount_amount:number;payment_method:string}>();
  if(!payment) return Response.json({success:false,error:"Payment not found"},{status:404});
  if(!(await getPaymentSettlementScope(env.DB,payment.customer_id,session)).allowed)
    return Response.json({success:false,error:"Payment outside assigned Branch / POP"},{status:403});
  if(payment.payment_status!=="pending") return Response.json({success:false,error:"Payment is no longer pending"},{status:409});
  if(payment.entry_by!==null && Number(payment.entry_by)===session.staffId) return Response.json({success:false,error:"You cannot approve or reject a payment you entered"},{status:403});
  try {
    let financeAccountId:number|null=null;
    if(decision==="completed"){
      const account=await env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(payment.payment_method).first<{id:number}>();
      if(!account)return Response.json({success:false,error:"Create an active Finance Account with the same name as the payment method before approving (e.g. cash, bank, bkash, nagad)"},{status:409});
      financeAccountId=account.id;
    }
    const statements=[
      env.DB.prepare("UPDATE payments SET payment_status=?,approved_by=?,approved_at=datetime('now') WHERE id=? AND payment_status='pending' AND (entry_by IS NULL OR entry_by<>?)")
        .bind(decision,session.staffId,paymentId,session.staffId),
      ...(decision==="completed"?[env.DB.prepare("UPDATE invoices SET status=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN 'paid' WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>0 THEN 'partial' ELSE 'unpaid' END, paid_date=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN datetime('now') ELSE NULL END WHERE id=? AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by=?)")
        .bind(payment.invoice_id,payment.invoice_id,payment.invoice_id,payment.invoice_id,paymentId,session.staffId)]:[]),
      ...(decision==="completed"&&financeAccountId!==null?[env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'in',?,'BDT','customer_payment','payment',?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment' AND reference_id=? AND entry_type='customer_payment')")
        .bind(financeAccountId,payment.amount,String(paymentId),"Approved customer payment via "+payment.payment_method,session.staffId,paymentId,session.staffId,String(paymentId))]:[]),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status=? AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs WHERE actor_staff_id=? AND action=? AND module='payments' AND entity_type='payment' AND entity_id=?)")
        .bind(session.staffId,"payment."+decision,"payments","payment",String(paymentId),JSON.stringify({decision,reason,finance_account_id:financeAccountId}),paymentId,decision,session.staffId,session.staffId,"payment."+decision,String(paymentId))
    ];
    const results=await env.DB.batch(statements);
    if(Number(results[0]?.meta?.changes||0)!==1) return Response.json({success:false,error:"Payment was already processed; refresh and try again"},{status:409});
    return Response.json({success:true,message:decision==="completed"?"Payment approved":"Payment rejected"},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return Response.json({success:false,error:"Payment decision could not be saved"},{status:500});
  }
}
