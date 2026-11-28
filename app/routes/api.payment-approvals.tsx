import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {canDeleteCollection,canReverseCollection,isGlobalCollectionAdmin,isScopedCollectionAdmin} from "../lib/daily-collection-permissions.server";
import {getPaymentSettlementScope} from "../lib/payment-settlement.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
async function paymentInScope(db:D1Database,customerId:number,s:NonNullable<Awaited<ReturnType<typeof getStaffSession>>>){
  if(!isScopedCollectionAdmin(s))return (await getPaymentSettlementScope(db,customerId,s)).allowed;
  return Boolean(await db.prepare("SELECT c.id FROM customers c WHERE c.id=? AND "+STAFF_CUSTOMER_SCOPE_SQL).bind(customerId,s.staffId).first());
}

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT p.id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.entry_by,p.received_by,"+
    "c.name AS customer_name,i.invoice_number FROM payments p "+
    "LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id "+
    "WHERE p.payment_status='pending' ORDER BY p.payment_date ASC,p.id ASC LIMIT 100"
  ).all();
  // Historical approval endpoint remains active, but must not leak other branches.
  const scoped=[];
  for(const p of results){
    const scope=await paymentInScope(env.DB,Number(p.customer_id),session);
    if(scope)scoped.push(p);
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
  if(input.decision==="reverse"){
    if(!canReverseCollection(session))
      return Response.json({success:false,error:"Collection reversal permission required"},{status:403});
    const id=input.payment_id;
    const reason=typeof input.reason==="string"?input.reason.trim():"";
    if(typeof id!=="number"||!Number.isSafeInteger(id)||id<=0||input.confirmed!==true||!reason||reason.length>500)
      return Response.json({success:false,error:"Confirm the selected payment and provide a reason (up to 500 characters)"},{status:400});
    const global=isGlobalCollectionAdmin(session);
    try{
      const result=await env.DB.prepare("INSERT INTO daily_collection_reversals(payment_id,reason,actor_id) "+
        "SELECT p.id,?,? FROM payments p JOIN customers c ON c.id=p.customer_id "+
        "WHERE p.id=? AND p.payment_status='completed' AND c.archived_at IS NULL"+
        (global?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL)+" RETURNING payment_id")
        .bind(reason,session.staffId,id,...(global?[]:[session.staffId])).first<{payment_id:number}>();
      if(result?.payment_id!==id)
        return Response.json({success:false,error:"Payment was not found in your scope or is not available for reversal."},{status:409});
      return Response.json({success:true,message:"Accounting reversal recorded. No money was sent or refunded."},{headers:{"Cache-Control":"no-store"}});
    }catch(error){
      const message=error instanceof Error?error.message:"";
      if(/not eligible|unique|changed during reversal|negative/i.test(message))
        return Response.json({success:false,error:"Payment cannot be reversed here. Finance review is required; nothing was changed."},{status:409});
      return Response.json({success:false,error:"Accounting reversal could not be saved."},{status:500});
    }
  }
  if(input.decision==="delete"){
    // Soft-delete only unapproved staff collection entries. Reuse the nonfinancial
    // rejected status; a distinct immutable audit action hides these from the ledger.
    if(!canDeleteCollection(session))
      return Response.json({success:false,error:"Collection deletion permission required"},{status:403});
    const ids=rawIds||[];
    const reason=typeof input.reason==="string"?input.reason.trim():"";
    if(input.confirmed!==true||!reason||reason.length>500||ids.length<1||ids.length>30||
       ids.some(id=>typeof id!=="number"||!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)
      return Response.json({success:false,error:"Confirm and provide a reason for 1–30 unique pending payments"},{status:400});
    const marks=ids.map(()=>"?").join(",");
    const global=isGlobalCollectionAdmin(session);
    const scopeArgs=global?[]:[session.staffId];
    const eligible="payment_status='pending' AND entry_by IS NOT NULL AND approved_at IS NULL AND approved_by IS NULL AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries l WHERE l.reference_type='payment' AND l.reference_id=CAST(payments.id AS TEXT))"+
      (global?"":" AND EXISTS(SELECT 1 FROM customers c WHERE c.id=payments.customer_id AND "+STAFF_CUSTOMER_SCOPE_SQL+")");
    const conflict=()=>Response.json({success:false,error:"Select only pending, unapproved staff collections with no ledger entry. Refresh and try again."},{status:409});
    try {
      const {results}=await env.DB.prepare("SELECT id,customer_id FROM payments WHERE id IN ("+marks+") AND "+eligible).bind(...ids,...scopeArgs).all<{id:number;customer_id:number}>();
      if(results.length!==ids.length)return conflict();
      for(const payment of results){
        if(!(await paymentInScope(env.DB,payment.customer_id,session)))
          return Response.json({success:false,error:"Payment outside assigned Branch / POP"},{status:403});
      }
      const batch=await env.DB.batch([
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "+
          "SELECT ?,'payment.deleted','payments','payment',CAST(id AS TEXT),? FROM payments WHERE id IN ("+marks+") "+
          "AND "+eligible+" AND (SELECT COUNT(*) FROM payments WHERE id IN ("+marks+") AND "+eligible+")=?")
          .bind(session.staffId,JSON.stringify({decision:"delete",previous_status:"pending",reason}),...ids,...scopeArgs,...ids,...scopeArgs,ids.length),
        env.DB.prepare("UPDATE payments SET payment_status='rejected' WHERE id IN ("+marks+") AND "+eligible+" AND changes()=?")
          .bind(...ids,...scopeArgs,ids.length),
      ]);
      if(Number(batch[0]?.meta?.changes||0)!==ids.length||Number(batch[1]?.meta?.changes||0)!==ids.length)return conflict();
      return Response.json({success:true,message:ids.length+" selected payment(s) removed; audit history retained"},{headers:{"Cache-Control":"no-store"}});
    }catch{
      return Response.json({success:false,error:"Payment deletion could not be recorded"},{status:500});
    }
  }
  if(rawIds){
    const ids=rawIds.map(Number);
    if(ids.length<1||ids.length>100||ids.some((id)=>!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)
      return Response.json({success:false,error:"Select between 1 and 100 unique valid payments"},{status:400});
    const decision=input.decision==="approve"?"completed":input.decision==="reject"?"rejected":null;
    if(!decision)return Response.json({success:false,error:"Valid decision is required"},{status:400});
    const reason=typeof input.reason==="string"?input.reason.trim():"";
    if(reason.length>500||(decision==="rejected"&&!reason))return Response.json({success:false,error:"Rejection requires a reason; notes must be 500 characters or fewer"},{status:400});
    const placeholders=ids.map(()=>"?").join(",");
    const rows=await env.DB.prepare("SELECT id,invoice_id,customer_id,entry_by,received_by,(amount+advance_amount) AS amount,discount_amount,payment_method,payment_status FROM payments WHERE id IN ("+placeholders+")").bind(...ids).all<{id:number;invoice_id:number;customer_id:number;entry_by:number|null;received_by:number|null;amount:number;discount_amount:number;payment_method:string;payment_status:string}>();
    if(rows.results.length!==ids.length||rows.results.some(p=>p.payment_status!=="pending"))
      return Response.json({success:false,error:"One or more selected payments are no longer pending. Refresh and select again."},{status:409});
    if(isScopedCollectionAdmin(session)&&rows.results.some(p=>p.entry_by===null))
      return Response.json({success:false,error:"This decision is limited to staff collection entries."},{status:403});
    // Fail the entire batch before any write if even one payment is outside scope.
    for(const p of rows.results){
      if(!(await paymentInScope(env.DB,p.customer_id,session)))
        return Response.json({success:false,error:"Payment outside assigned Branch / POP"},{status:403});
    }
    if(decision==="rejected"&&rows.results.some(p=>p.entry_by!==null&&Number(p.entry_by)===session.staffId))
      return Response.json({success:false,error:"You cannot reject a payment you entered"},{status:403});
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
      // Only the Daily Collection bulk approval route may request this narrow
      // exception. Both a row approval and a bulk approval use payment_ids.
      const ownReceivedEntry=decision==="completed"&&rows.results.some(
        p=>p.entry_by===session.staffId&&p.received_by===session.staffId
      );
      const selection=JSON.stringify(ids);
      if(ownReceivedEntry){
        statements.push(env.DB.prepare("INSERT INTO daily_collection_approve_pending(reviewer_id,payment_ids) VALUES(?,?)")
          .bind(session.staffId,selection));
      }else{
        const reviewGuard=decision==="rejected"?" AND (entry_by IS NULL OR entry_by<>?)":"";
        const reviewArgs=decision==="rejected"?[session.staffId]:[];
        statements.push(env.DB.prepare("UPDATE payments SET payment_status=?,approved_by=?,approved_at=datetime('now') WHERE id IN (SELECT value FROM json_each(?)) AND payment_status='pending'"+reviewGuard+" AND (SELECT COUNT(*) FROM payments WHERE id IN (SELECT value FROM json_each(?)) AND payment_status='pending'"+reviewGuard+")=?")
          .bind(decision,session.staffId,selection,...reviewArgs,selection,...reviewArgs,ids.length));
      }
      if(decision==="completed") for(const invoiceId of invoiceIds) statements.push(env.DB.prepare("UPDATE invoices SET status=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN 'paid' WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>0 THEN 'partial' ELSE 'unpaid' END,paid_date=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN datetime('now') ELSE NULL END WHERE id=? AND EXISTS(SELECT 1 FROM payments WHERE invoice_id=? AND id IN (SELECT value FROM json_each(?)) AND payment_status='completed' AND approved_by=?)").bind(invoiceId,invoiceId,invoiceId,invoiceId,invoiceId,selection,session.staffId));
      for(const p of rows.results){
        if(decision==="completed") statements.push(env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'in',?,'BDT','customer_payment','payment',?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment' AND reference_id=? AND entry_type='customer_payment')").bind(accountIds.get(p.payment_method.toLowerCase()),p.amount,String(p.id),"Approved customer payment via "+p.payment_method,session.staffId,p.id,session.staffId,String(p.id)));
        statements.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?, ?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status=? AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs WHERE actor_staff_id=? AND action=? AND module='payments' AND entity_type='payment' AND entity_id=?)").bind(session.staffId,"payment."+decision,"payments","payment",String(p.id),JSON.stringify({decision,batch:true,selected_count:ids.length,reason:reason||null,self_approved:decision==="completed"&&p.entry_by!==null&&Number(p.entry_by)===session.staffId}),p.id,decision,session.staffId,session.staffId,"payment."+decision,String(p.id)));
      }
      const results=await env.DB.batch(statements);
      if(!ownReceivedEntry&&Number(results[0]?.meta?.changes||0)!==ids.length)
        return Response.json({success:false,error:"Selected payments changed before approval; no batch changes were committed. Refresh and retry."},{status:409});
      return Response.json({success:true,message:ids.length+" selected payment(s) "+(decision==="completed"?"approved":"rejected")},{headers:{"Cache-Control":"no-store"}});
    } catch (error) {
      if(error instanceof Error&&error.message.includes("Daily Collection payment selection is no longer pending"))
        return Response.json({success:false,error:"Selected payments changed before approval; no batch changes were committed. Refresh and retry."},{status:409});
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
  if(!(await paymentInScope(env.DB,payment.customer_id,session)))
    return Response.json({success:false,error:"Payment outside assigned Branch / POP"},{status:403});
  if(isScopedCollectionAdmin(session))
    return Response.json({success:false,error:"Use Daily Bill Collection to review staff payments."},{status:403});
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
