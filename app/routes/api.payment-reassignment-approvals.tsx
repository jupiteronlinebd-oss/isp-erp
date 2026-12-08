import type {ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {ensureInvoiceAccountingSchema,invoiceAccountingSql,readInvoiceAccounting} from "../lib/payment-invoice-accounting.server";
import {getPaymentSettlementScope} from "../lib/payment-settlement.server";
export async function loader({context,request}:import("react-router").LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.reassign.approve"))return Response.json({success:false,error:"Reassignment review permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT r.*,p.payment_method,c1.name AS source_customer_name,c2.name AS target_customer_name,i1.invoice_number AS source_invoice_number,i2.invoice_number AS target_invoice_number FROM payment_reassignment_requests r JOIN payments p ON p.id=r.payment_id JOIN customers c1 ON c1.id=r.source_customer_id JOIN customers c2 ON c2.id=r.target_customer_id JOIN invoices i1 ON i1.id=r.source_invoice_id JOIN invoices i2 ON i2.id=r.target_invoice_id WHERE r.status='pending' ORDER BY r.created_at ASC LIMIT 100").all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.reassign.approve"))return Response.json({success:false,error:"Reassignment approval permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 const id=Number(b?.request_id),decision=b?.decision==="approve"?"approved":b?.decision==="reject"?"rejected":null;
 if(!Number.isSafeInteger(id)||id<=0||!decision)return Response.json({success:false,error:"Valid request_id and decision are required"},{status:400});
 const r=await env.DB.prepare("SELECT * FROM payment_reassignment_requests WHERE id=? AND status='pending'").bind(id).first<any>();
 if(!r)return Response.json({success:false,error:"Reassignment request is no longer pending"},{status:409});
 if(Number(r.requested_by)===s.staffId)return Response.json({success:false,error:"Requester cannot approve or reject their own reassignment"},{status:403});
 try{
  // A reassignment touches two customers. Authorize both before any write,
  // including additive accounting schema preparation on a fresh installation.
  for(const customerId of [Number(r.source_customer_id),Number(r.target_customer_id)]){
   if(!(await getPaymentSettlementScope(env.DB,customerId,s)).allowed)
    return Response.json({success:false,error:"Reassignment outside assigned Branch / POP"},{status:403});
  }
  if(decision==="rejected"){
   await env.DB.batch([
    env.DB.prepare("UPDATE payment_reassignment_requests SET status='rejected',reviewed_by=?,reviewed_at=datetime('now') WHERE id=? AND status='pending' AND requested_by<>?").bind(s.staffId,id,s.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,CASE WHEN changes()=1 THEN 'payment.reassignment.rejected' ELSE NULL END,'payments','payment_reassignment',?,?)")
      .bind(s.staffId,String(id),JSON.stringify({reason:typeof b.reason==="string"?b.reason.slice(0,500):""}))
   ]);
   return Response.json({success:true,message:"Reassignment rejected"});
  }
  // Read only required existing columns until identities and both invoice
  // owners are confirmed; absent optional columns must not force early DDL.
  const selected=await env.DB.prepare("SELECT id,invoice_id,customer_id,amount,COALESCE(discount_amount,0) AS discount_amount,payment_method,entry_by,received_by,payment_status FROM payments WHERE id=?").bind(r.payment_id).first<any>();
  if(!selected||selected.payment_status!=="completed"||Number(selected.invoice_id)!==Number(r.source_invoice_id)||Number(selected.customer_id)!==Number(r.source_customer_id)||Number(selected.amount)!==Number(r.amount))
   return Response.json({success:false,error:"Original payment changed; reassignment cannot proceed"},{status:409});
  const owners=await env.DB.prepare("SELECT i.id,i.customer_id FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.status<>'cancelled' AND ((i.id=? AND i.customer_id=?) OR (i.id=? AND i.customer_id=?))")
   .bind(r.source_invoice_id,r.source_customer_id,r.target_invoice_id,r.target_customer_id).all<{id:number;customer_id:number}>();
  if(!owners.results.some(i=>i.id===Number(r.source_invoice_id)&&i.customer_id===Number(r.source_customer_id))||!owners.results.some(i=>i.id===Number(r.target_invoice_id)&&i.customer_id===Number(r.target_customer_id)))
   return Response.json({success:false,error:"Source or target invoice is no longer available"},{status:409});
  const capabilities=await ensureInvoiceAccountingSchema(env.DB);
  const advance=capabilities.advanceAmount?"COALESCE(p.advance_amount,0)":"0";
  const receiptCash="(CAST(ROUND(p.amount*100) AS INTEGER)+CAST(ROUND("+advance+"*100) AS INTEGER))/100.0";
  const p=await env.DB.prepare("SELECT p.id,p.invoice_id,p.customer_id,p.amount,"+advance+" AS advance_amount,COALESCE(p.discount_amount,0) AS discount_amount,p.payment_method,p.entry_by,p.received_by,p.payment_status,p.entered_customer_code,p.payer_name,p.payer_phone FROM payments p WHERE p.id=?").bind(r.payment_id).first<any>();
  const requiredSnapshot=["invoice_id","customer_id","amount","discount_amount","payment_method","entry_by","received_by","payment_status"];
  if(!p||requiredSnapshot.some(key=>!Object.is(selected[key],p[key])))
    return Response.json({success:false,error:"Original payment changed after authorization; reassignment cannot proceed"},{status:409});
  const source=await readInvoiceAccounting(env.DB,r.source_invoice_id,r.source_customer_id,capabilities);
  const target=await readInvoiceAccounting(env.DB,r.target_invoice_id,r.target_customer_id,capabilities);
  if(!source?.ready||!target?.ready)return Response.json({success:false,error:"Source or target invoice requires accounting review before reassignment; no payments changed."},{status:409});
  const ledgerRows=await env.DB.prepare("SELECT id,account_id,amount,currency FROM finance_ledger_entries WHERE reference_type='payment' AND reference_id=? AND direction='in' AND entry_type='customer_payment' LIMIT 2").bind(String(p.id)).all<{id:number;account_id:number;amount:number;currency:string}>();
  const ledger=ledgerRows.results.length===1?ledgerRows.results[0]:null;
  const receivedMinor=Math.round(p.amount*100)+Math.round(p.advance_amount*100);
  if(!ledger||ledger.currency!=="BDT"||typeof ledger.amount!=="number"||!Number.isFinite(ledger.amount)||Math.abs(ledger.amount*100-Math.round(ledger.amount*100))>=0.00001||Math.round(ledger.amount*100)!==receivedMinor)
    return Response.json({success:false,error:"Original payment has no unique matching cash ledger entry. Manual finance review is required; no changes made."},{status:409});
  const newPaymentId=crypto.randomUUID();
  const sourceSql=invoiceAccountingSql("source",capabilities),targetSql=invoiceAccountingSql("target",capabilities),projection=invoiceAccountingSql("invoices",capabilities);
  const requestSnapshot=["request_number","payment_id","source_customer_id","source_invoice_id","target_customer_id","target_invoice_id","amount","requested_by"];
  const paymentSnapshot=["invoice_id","customer_id","amount","payment_method","entry_by","received_by"];
  const exactRequest=requestSnapshot.map(key=>key+" IS ?").join(" AND ");
  const exactPayment=paymentSnapshot.map(key=>"p."+key+" IS ?").join(" AND ")+" AND "+advance+" IS ? AND COALESCE(p.discount_amount,0) IS ?";
  const completed="EXISTS(SELECT 1 FROM payments replacement JOIN payment_reassignment_requests request ON request.id=? WHERE replacement.transaction_id=? AND replacement.payment_status='completed' AND replacement.approved_by=? AND replacement.invoice_id=request.target_invoice_id AND replacement.customer_id=request.target_customer_id AND request.status='approved' AND request.reviewed_by=?)";
  // The source opening check runs before reversal. Its later lower cash total is
  // the authorized result of reassignment, not an unexplained opening balance.
  const results=await env.DB.batch([
   env.DB.prepare("UPDATE payment_reassignment_requests SET status='approved',reviewed_by=?,reviewed_at=datetime('now'),completed_at=datetime('now') WHERE id=? AND status='pending' AND requested_by<>? AND "+exactRequest+
     " AND EXISTS(SELECT 1 FROM payments p WHERE p.id=? AND p.payment_status='completed' AND "+exactPayment+")"+
     " AND EXISTS(SELECT 1 FROM invoices source WHERE source.id=? AND source.customer_id=? AND source.archived_at IS NULL AND source.status<>'cancelled' AND ("+sourceSql.guard+"))"+
     " AND EXISTS(SELECT 1 FROM invoices target WHERE target.id=? AND target.customer_id=? AND target.archived_at IS NULL AND target.status<>'cancelled' AND ("+targetSql.guard+") AND ROUND(target.amount*100)-("+targetSql.reservedMinor+")>=?)"+
     " AND EXISTS(SELECT 1 FROM finance_ledger_entries original WHERE original.id=? AND original.account_id=? AND original.amount IS ? AND original.currency='BDT' AND original.direction='in' AND original.reference_type='payment' AND original.reference_id=? AND original.entry_type='customer_payment')"+
     " AND (SELECT COUNT(*) FROM finance_ledger_entries original WHERE original.reference_type='payment' AND original.reference_id=? AND original.direction='in' AND original.entry_type='customer_payment')=1"+
     " AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries previous WHERE previous.reference_type='payment_reassignment' AND previous.reference_id=payment_reassignment_requests.request_number)")
    .bind(s.staffId,id,s.staffId,...requestSnapshot.map(key=>r[key]),p.id,...paymentSnapshot.map(key=>p[key]),p.advance_amount,p.discount_amount,r.source_invoice_id,r.source_customer_id,r.target_invoice_id,r.target_customer_id,Math.round((p.amount+p.discount_amount)*100),ledger.id,ledger.account_id,ledger.amount,String(p.id),String(p.id)),
   env.DB.prepare("UPDATE payments SET payment_status='reversed' WHERE id=? AND payment_status='completed' AND invoice_id=? AND customer_id=? AND changes()=1 AND EXISTS(SELECT 1 FROM payment_reassignment_requests WHERE id=? AND status='approved' AND reviewed_by=?)")
    .bind(p.id,r.source_invoice_id,r.source_customer_id,id,s.staffId),
   env.DB.prepare("INSERT INTO payments(invoice_id,customer_id,amount"+(capabilities.advanceAmount?",advance_amount":"")+",discount_amount,payment_method,transaction_id,reference,notes,payment_status,entry_by,received_by,approved_by,approved_at,entered_customer_code,payer_name,payer_phone"+(capabilities.appliedAmount?",applied_amount":"")+") "+
     "SELECT ?,?,p.amount"+(capabilities.advanceAmount?","+advance:"")+",COALESCE(p.discount_amount,0),p.payment_method,?,NULL,?,'completed',p.entry_by,p.received_by,?,datetime('now'),p.entered_customer_code,p.payer_name,p.payer_phone"+(capabilities.appliedAmount?",p.amount":"")+
     " FROM payments p WHERE p.id=? AND p.payment_status='reversed' AND changes()=1 AND EXISTS(SELECT 1 FROM payment_reassignment_requests WHERE id=? AND status='approved' AND reviewed_by=?)")
    .bind(r.target_invoice_id,r.target_customer_id,newPaymentId,"Reassigned from payment "+p.id,s.staffId,p.id,id,s.staffId),
   // Required action aborts the complete transaction if either preceding
   // transition was a no-op. The fresh payment UUID fences every later write.
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,CASE WHEN changes()=1 THEN 'payment.reassignment.completed' ELSE NULL END,'payments','payment_reassignment',?,?,?)")
    .bind(s.staffId,String(id),JSON.stringify({old_payment_id:p.id,source_invoice_id:r.source_invoice_id,source_customer_id:r.source_customer_id}),JSON.stringify({new_payment_id:newPaymentId,target_invoice_id:r.target_invoice_id,target_customer_id:r.target_customer_id,amount:p.amount,ledger_account_id:ledger.account_id})),
   env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'out',"+receiptCash+",'BDT','payment_reassignment_reversal','payment_reassignment',?,?,? FROM payments p WHERE p.id=? AND p.payment_status='reversed' AND "+completed)
    .bind(ledger.account_id,r.request_number,"Reverse original payment "+p.id,s.staffId,p.id,id,newPaymentId,s.staffId,s.staffId),
   env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'in',"+receiptCash+",'BDT','payment_reassignment_settlement','payment_reassignment',?,?,? FROM payments p WHERE p.transaction_id=? AND p.payment_status='completed' AND "+completed)
    .bind(ledger.account_id,r.request_number,"Settle target invoice "+r.target_invoice_id,s.staffId,newPaymentId,id,newPaymentId,s.staffId,s.staffId),
   env.DB.prepare("UPDATE invoices SET "+projection.assignments+",status="+projection.statusSql+",paid_date="+projection.paidDateSql+" WHERE id=? AND customer_id=? AND "+completed)
    .bind(r.source_invoice_id,r.source_customer_id,id,newPaymentId,s.staffId,s.staffId),
   env.DB.prepare("UPDATE invoices SET "+projection.assignments+",status="+projection.statusSql+",paid_date="+projection.paidDateSql+" WHERE id=? AND customer_id=? AND "+completed)
    .bind(r.target_invoice_id,r.target_customer_id,id,newPaymentId,s.staffId,s.staffId)
  ]);
  if(Number(results[0]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Reassignment request changed; refresh before retrying."},{status:409});
  return Response.json({success:true,message:"Payment reassigned. Original settlement reversed and target invoice settled.",new_payment_id:newPaymentId});
 }catch(error){
  if(/NOT NULL constraint failed: erp_audit_logs\.action/i.test(String(error)))
   return Response.json({success:false,error:"Reassignment request or invoice changed; no batch changes were committed. Refresh and retry."},{status:409});
  return Response.json({success:false,error:"Reassignment could not be completed. Check payment and finance ledgers before retrying."},{status:500});
 }
}
