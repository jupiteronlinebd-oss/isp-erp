/**
 * JupiterBD PaymentSettlementEngine.
 *
 * This is the single settlement service for the EXISTING payments and invoices.
 * It does not duplicate the payments ledger, change active gateway URLs or
 * accept unverified callbacks. No private router/PPPoE action is performed.
 */
import {hasPermission,type StaffSession} from "./auth.server";
import {linkedCustomerRouter} from "./customer-connection.server";

import {SETTLEMENT_GATEWAYS,type SettlementGateway,type SettlementMode} from "./payment-settlement.constants";
export const adminSession=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const validGateway=(v:unknown):v is SettlementGateway=>SETTLEMENT_GATEWAYS.includes(v as SettlementGateway);
export const gatewayFromMethod=(m:string):SettlementGateway|null=>{
 const value=m.toLowerCase().trim().replace(/[\s-]+/g,"_");
 if(value==="manual_send_money"||value==="send_money")return "manual_send_money";
 if(value==="ssl_commerz"||value==="sslcommerz")return "sslcommerz";
 return validGateway(value)?value:null;
};
export async function getSettlementMode(db:D1Database,gateway:SettlementGateway):Promise<SettlementMode>{
 const row=await db.prepare("SELECT settlement_mode FROM payment_gateway_settlement_modes WHERE gateway=?")
  .bind(gateway).first<{settlement_mode:string}>();
 // Fail closed when migration / configuration is incomplete.
 return row?.settlement_mode==="auto"?"auto":"manual";
}
type PaymentRow={id:number;invoice_id:number;customer_id:number;amount:number;discount_amount:number;payment_method:string;payment_status:string;entry_by:number|null;received_by:number|null;reference:string|null;transaction_id:string|null;payer_phone:string|null;};
const legalId=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;
const money=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)&&n>0&&n<=100_000_000&&Math.round(n*100)===n*100;
const audit=(data:unknown)=>JSON.stringify(data).slice(0,2000);

export async function getPaymentSettlementScope(db:D1Database,customerId:number,actor:StaffSession|null){
 const link=await linkedCustomerRouter(db,customerId);
 if(!actor)return {allowed:true,branch_id:link?.branch_id??null,pop_id:link?.pop_id??null};
 if(adminSession(actor))return {allowed:true,branch_id:link?.branch_id??null,pop_id:link?.pop_id??null};
 if(!link?.branch_id)return {allowed:false,branch_id:null,pop_id:null};
 const assigned=await db.prepare("SELECT 1 AS ok FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR (? IS NOT NULL AND pop_id=?)) LIMIT 1")
 .bind(actor.staffId,link.branch_id,link.pop_id,link.pop_id).first();
 return {allowed:Boolean(assigned),branch_id:link.branch_id,pop_id:link.pop_id};
}
async function ensurePayment(db:D1Database,paymentId:number){
 const p=await db.prepare(
  "SELECT p.id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.discount_amount,p.payment_method,p.payment_status,"+
  "p.entry_by,p.received_by,p.reference,p.transaction_id,p.payer_phone "+
  "FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN customers c ON c.id=p.customer_id "+
  "WHERE p.id=? AND i.customer_id=p.customer_id AND i.archived_at IS NULL AND c.archived_at IS NULL"
 ).bind(paymentId).first<PaymentRow>();
 return p;
}
/**
 * Read-only PayBill customer-code resolution. Never settles from a customer
 * code alone: the provider order and payment must be verified separately.
 * A missing, archived or ambiguous code is treated as unmatched.
 */
export async function resolvePaybillCustomerCode(db:D1Database,rawCode:string){
 // DB must be the authenticated installation's isolated business binding.
 const code=rawCode.trim();
 if(!/^[A-Za-z0-9+][A-Za-z0-9._/+ -]{0,63}$/.test(code))
  return {matched:false as const,reason:"invalid_code" as const};
 type Match={id:number;client_code:string};
 const result=(rows:Match[])=>rows.length===1
  ? {matched:true as const,customerId:rows[0].id,customerCode:rows[0].client_code}
  : {matched:false as const,reason:rows.length?"ambiguous_code" as const:"unknown_code" as const};
 const current=(await db.prepare("SELECT id,client_code FROM customers WHERE trim(client_code)=? COLLATE NOCASE AND archived_at IS NULL LIMIT 2").bind(code).all<Match>()).results||[];
 if(current.length)return result(current);
 // A reserved code belonging to an archived owner must not fall through.
 const legacy=(await db.prepare("SELECT l.customer_id AS id,c.client_code,c.archived_at FROM legacy_client_codes l LEFT JOIN customers c ON c.id=l.customer_id WHERE l.client_code=? COLLATE NOCASE LIMIT 2").bind(code).all<Match & {archived_at:string|null}>()).results||[];
 if(legacy.length)return legacy.length===1&&legacy[0].archived_at===null&&legacy[0].client_code?result(legacy):{matched:false as const,reason:"unknown_code" as const};
 const usernames=(await db.prepare("SELECT id,client_code FROM customers WHERE username=? COLLATE NOCASE AND archived_at IS NULL LIMIT 2").bind(code).all<Match>()).results||[];
 if(usernames.length)return result(usernames);
 const compact=code.replace(/[ -]/g,"").replace(/^\+/,"");
 const mobile=/^8801[3-9][0-9]{8}$/.test(compact)?"0"+compact.slice(3):compact;
 if(!/^01[3-9][0-9]{8}$/.test(mobile))return result([]);
 const normalized="replace(replace(replace(trim(phone),' ',''),'-',''),'+','')";
 const matches=(await db.prepare("SELECT id,client_code FROM customers WHERE archived_at IS NULL AND "+normalized+" IN (?,?) LIMIT 2").bind(mobile,"88"+mobile).all<Match>()).results||[];
 if(matches.length>1)return {matched:false as const,reason:"ambiguous_code" as const,error:"Ambiguous / Multiple accounts found. Please enter your specific Client Code"};
 return result(matches);
}


/**
 * Resolve an outstanding invoice for a PayBill customer code without posting
 * funds. A verified provider transaction must still bind the selected invoice
 * and amount before the settlement engine can be invoked.
 */
export async function resolvePaybillOutstandingInvoices(db:D1Database,rawCode:string){
 const customer=await resolvePaybillCustomerCode(db,rawCode);
 if(!customer.matched)return {...customer,invoices:[]};
 const rows=await db.prepare(
  "SELECT i.id,i.invoice_number,i.amount,i.status,"+
  "COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p "+
  "WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'),0) AS paid "+
  "FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL "+
  "ORDER BY i.id DESC LIMIT 100"
 ).bind(customer.customerId).all<{id:number;invoice_number:string;amount:number;status:string;paid:number}>();
 const invoices=(rows.results||[]).map(i=>({
  invoiceId:i.id,invoiceNumber:i.invoice_number,
  outstandingAmount:Math.max(0,Math.round((i.amount-i.paid)*100)/100)
 })).filter(i=>i.outstandingAmount>0);
 return {...customer,invoices};
}

export class SettlementError extends Error{
 constructor(message:string,readonly status=400){super(message);}
}
async function approveOrReject(
 db:D1Database,paymentId:number,actor:StaffSession|null,decision:"approve"|"reject",
 autoVerified=false,reason=""
){
 if(!legalId(paymentId))throw new SettlementError("Invalid payment id");
 if(actor&&!hasPermission(actor,"billing.collect"))throw new SettlementError("billing.collect permission required",403);
 const p=await ensurePayment(db,paymentId);
 if(!p)throw new SettlementError("Payment/invoice/customer not found",404);
 if(p.payment_status!=="pending")throw new SettlementError("Payment already processed",409);
 if(actor&&(p.entry_by===actor.staffId||p.received_by===actor.staffId))
  throw new SettlementError("Maker/receiver cannot approve own payment",403);
 const gateway=gatewayFromMethod(p.payment_method);
 if(!gateway)throw new SettlementError("Unsupported gateway for settlement",409);
 const scope=await getPaymentSettlementScope(db,p.customer_id,actor);
 if(!scope.allowed)throw new SettlementError("Payment outside assigned branch/POP",403);
 const existing=await db.prepare(
   "SELECT id,status,settlement_mode,verified_at,verification_source FROM payment_settlements WHERE payment_id=?"
 ).bind(p.id).first<{id:number;status:string;settlement_mode:string;verified_at:string|null;verification_source:string|null}>();
 if(existing&&existing.status!=="pending")throw new SettlementError("Settlement is already finalized",409);
 if(autoVerified&&(!existing?.verified_at||!existing.verification_source))
  throw new SettlementError("Verified gateway evidence required for automatic settlement",409);
 if(!autoVerified&&!actor)throw new SettlementError("Staff approval required for manual settlement",403);
 const mode=existing?.settlement_mode==="auto"?"auto":"manual";
 if(autoVerified&&mode!=="auto")
   throw new SettlementError("Gateway is configured for manual approval",409);
 if(decision==="approve"){
  const account=await db.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active' LIMIT 1")
   .bind(p.payment_method).first<{id:number}>();
  if(!account)throw new SettlementError("Active matching finance account required",409);
  const settlementStatus=autoVerified?"auto_settled":"manual_settled";
  const statements=[
   db.prepare(
    "INSERT OR IGNORE INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,status,amount,sender_number,transaction_id,requested_by) "+
    "SELECT ?,?,?,?,?,?,?,'pending',?,?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='pending')"
   ).bind(p.id,p.invoice_id,p.customer_id,scope.branch_id,scope.pop_id,gateway,"manual",p.amount,p.payer_phone,p.reference||p.transaction_id,p.entry_by,p.id),
   db.prepare(
    "UPDATE payments SET payment_status='completed',approved_by=?,approved_at=datetime('now') "+
    "WHERE id=? AND payment_status='pending' AND (entry_by IS NULL OR entry_by<>?) AND (received_by IS NULL OR received_by<>?) "+
    "AND EXISTS(SELECT 1 FROM payment_settlements WHERE payment_id=? AND status='pending')"
   ).bind(actor?.staffId??null,p.id,actor?.staffId??-1,actor?.staffId??-1,p.id),
   db.prepare(
    "UPDATE invoices SET status=CASE WHEN "+
    "(SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN 'paid' "+
    "WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>0 THEN 'partial' ELSE 'unpaid' END,"+
    "paid_date=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount "+
    "THEN datetime('now') ELSE NULL END WHERE id=? AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?)"
   ).bind(p.invoice_id,p.invoice_id,p.invoice_id,p.invoice_id,p.id,actor?.staffId??null),
   db.prepare(
    "INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) "+
    "SELECT ?,'in',?,'BDT','customer_payment','payment',?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?) "+
    "AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment' AND reference_id=? AND entry_type='customer_payment')"
   ).bind(account.id,p.amount,String(p.id),settlementStatus+" via "+gateway,actor?.staffId??null,p.id,actor?.staffId??null,String(p.id)),
   db.prepare(
    "UPDATE payment_settlements SET status=?,approved_by=?,approved_at=datetime('now'),updated_at=datetime('now') "+
    "WHERE payment_id=? AND status='pending' AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?)"
   ).bind(settlementStatus,actor?.staffId??null,p.id,p.id,actor?.staffId??null),
   db.prepare(
    "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "+
    "SELECT ?,'payment.settlement.'||?,'payments','payment',?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?)"
   ).bind(actor?.staffId??null,settlementStatus,String(p.id),audit({gateway,mode,status:settlementStatus,reason:reason.slice(0,500),branch_id:scope.branch_id,pop_id:scope.pop_id}),p.id,actor?.staffId??null)
  ];
  const result=await db.batch(statements);
  if(Number(result[1]?.meta?.changes||0)!==1||Number(result[4]?.meta?.changes||0)!==1)
   throw new SettlementError("Concurrent settlement changed; review ledger before retrying",409);
  return {payment_id:p.id,status:settlementStatus,customer_id:p.customer_id,
   service_restore:"Not automatically enabled: an authenticated billing-origin suspension and live router ACK must be verified before changing PPPoE state."};
 }
 // Rejection writes no payment to the finance ledger and never changes the router.
 const statements=[
  db.prepare(
    "INSERT OR IGNORE INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,status,amount,sender_number,transaction_id,requested_by) "+
    "SELECT ?,?,?,?,?,?,?,'pending',?,?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='pending')"
  ).bind(p.id,p.invoice_id,p.customer_id,scope.branch_id,scope.pop_id,gateway,mode,p.amount,p.payer_phone,p.reference||p.transaction_id,p.entry_by,p.id),
  db.prepare("UPDATE payments SET payment_status='rejected',approved_by=?,approved_at=datetime('now') "+
    "WHERE id=? AND payment_status='pending' AND (entry_by IS NULL OR entry_by<>?) AND (received_by IS NULL OR received_by<>?) "+
    "AND EXISTS(SELECT 1 FROM payment_settlements WHERE payment_id=? AND status='pending')")
   .bind(actor?.staffId??null,p.id,actor?.staffId??-1,actor?.staffId??-1,p.id),
  db.prepare("UPDATE payment_settlements SET status='rejected',rejected_by=?,rejected_at=datetime('now'),reason=?,updated_at=datetime('now') "+
   "WHERE payment_id=? AND status='pending' AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='rejected' AND approved_by IS ?)")
   .bind(actor?.staffId??null,reason.slice(0,500)||null,p.id,p.id,actor?.staffId??null),
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "+
   "SELECT ?,'payment.settlement.rejected','payments','payment',?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='rejected' AND approved_by IS ?)")
   .bind(actor?.staffId??null,String(p.id),audit({reason:reason.slice(0,500),gateway}),p.id,actor?.staffId??null)
 ];
 const result=await db.batch(statements);
 if(Number(result[1]?.meta?.changes||0)!==1||Number(result[2]?.meta?.changes||0)!==1)
  throw new SettlementError("Concurrent rejection; refresh before retrying",409);
 return {payment_id:p.id,status:"rejected",customer_id:p.customer_id};
}
export const executeFinalSettlement=(db:D1Database,paymentId:number,actor:StaffSession|null,autoVerified=false)=>
 approveOrReject(db,paymentId,actor,"approve",autoVerified);
export const rejectManualSettlement=(db:D1Database,paymentId:number,actor:StaffSession,reason:string)=>
 approveOrReject(db,paymentId,actor,"reject",false,reason);

/**
 * PRIVATE API for a future provider adapter AFTER server-to-server verification.
 * This function is deliberately not exposed by a public webhook endpoint.
 * Caller must ensure merchant account, order ID, invoice, amount, currency,
 * provider transaction ID and signed verified-success state match precisely.
 */
export type VerifiedIncomingPayment={
  gateway:SettlementGateway;invoiceId:number;customerId:number;amount:number;
  transactionId:string;senderNumber?:string;verificationSource:string;
  verifiedByServer:true;currency:"BDT";internalOrderId:string;
};
export async function processIncomingPayment(db:D1Database,e:VerifiedIncomingPayment){
 if(!validGateway(e.gateway)||!legalId(e.invoiceId)||!legalId(e.customerId)||!money(e.amount)||
    e.currency!=="BDT"||e.verifiedByServer!==true||
    !/^[A-Za-z0-9._/-]{4,100}$/.test(e.transactionId)||
    !/^[A-Za-z0-9._/-]{4,100}$/.test(e.internalOrderId)||
    !e.verificationSource?.startsWith("provider-server-verify:"))
  throw new SettlementError("Verified provider payment with signed merchant order evidence required",403);
 // Only a previously verified live order may be posted. The caller must be
 // the server-owned provider verifier, never a browser or callback directly.
 const order=await db.prepare("SELECT a.id,a.merchant_account_id,m.branch_id,m.pop_id,m.provider FROM payment_checkout_attempts a JOIN payment_merchant_accounts m ON m.id=a.merchant_account_id WHERE a.internal_order_id=? AND a.gateway=? AND a.invoice_id=? AND a.customer_id=? AND a.amount_minor=? AND a.currency='BDT' AND a.environment='live' AND a.provider_transaction_id=? AND a.status='verified' AND a.verified_at IS NOT NULL AND m.environment='live' AND m.status='verified'")
  .bind(e.internalOrderId,e.gateway,e.invoiceId,e.customerId,Math.round(e.amount*100),e.transactionId).first<{id:number;merchant_account_id:number;branch_id:number;pop_id:number|null;provider:string}>();
 if(!order)throw new SettlementError("Verified live order required",409);
 const provider=e.gateway==="bkash"?"BKASH_PAYBILL":e.gateway==="nagad"?"NAGAD_PAYBILL":null;
 if(!provider||order.provider!==provider)throw new SettlementError("Merchant provider mismatch",403);
 const scope=await getPaymentSettlementScope(db,e.customerId,null);
 if(!scope.branch_id||scope.branch_id!==order.branch_id||(order.pop_id!==null&&scope.pop_id!==order.pop_id))
  throw new SettlementError("Merchant scope mismatch",403);
 const permission=await db.prepare("SELECT enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND portal='customer' AND (pop_id IS NULL OR pop_id=?) ORDER BY CASE WHEN pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1").bind(provider,scope.branch_id,scope.pop_id).first<{enabled:number}>();
 if(permission?.enabled!==1)throw new SettlementError("PayBill disabled for this scope",403);
 if(await getSettlementMode(db,e.gateway)!=="auto")throw new SettlementError("Gateway requires manual settlement",409);
 const accounts=(await db.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active' LIMIT 2").bind(e.gateway).all<{id:number}>()).results||[];
 if(accounts.length!==1)throw new SettlementError("Unique active finance account required",409);
 const reference=e.transactionId.toLowerCase();
 // A single D1 transaction reserves the existing global reference, inserts
 // the existing payment/settlement/ledger records and updates the invoice.
 // An unconditional registry insert is the concurrency gate; a guarded
 // payment insert that finds no eligible invoice causes the subsequent
 // NOT NULL settlement insert to fail and roll back the entire batch.
 const paymentKey=crypto.randomUUID();
 const paymentLookup="(SELECT id FROM payments WHERE transaction_id=?)";
 const paid="(SELECT COALESCE(SUM(amount+COALESCE(discount_amount,0)),0) FROM payments WHERE invoice_id=invoices.id AND customer_id=invoices.customer_id AND payment_status='completed')";
 try{
  await db.batch([
   db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(?,'payment',?)").bind(reference,paymentKey),
   db.prepare("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id,reference,payment_status,approved_at) SELECT i.id,i.customer_id,?,0,?,?,?,'completed',datetime('now') FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? AND i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('completed','pending')),0))*100)>=? AND NOT EXISTS(SELECT 1 FROM payments WHERE lower(trim(transaction_id))=? OR lower(trim(reference))=?) AND EXISTS(SELECT 1 FROM payment_checkout_attempts WHERE id=? AND status='verified' AND provider_transaction_id=?) AND EXISTS(SELECT 1 FROM payment_gateway_settlement_modes WHERE gateway=? AND settlement_mode='auto')")
    .bind(e.amount,e.gateway,paymentKey,e.transactionId,e.invoiceId,e.customerId,Math.round(e.amount*100),reference,reference,order.id,e.transactionId,e.gateway),
   db.prepare("INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,status,amount,currency,transaction_id,verification_source,verified_at,approved_at) VALUES("+paymentLookup+",?,?,?,?,?,'auto','auto_settled',?,'BDT',?,?,datetime('now'),datetime('now'))")
    .bind(paymentKey,e.invoiceId,e.customerId,scope.branch_id,scope.pop_id,e.gateway,e.amount,e.transactionId,e.verificationSource),
   db.prepare("UPDATE invoices SET status=CASE WHEN ROUND("+paid+"*100)>=ROUND(amount*100) THEN 'paid' ELSE 'partial' END, paid_date=CASE WHEN ROUND("+paid+"*100)>=ROUND(amount*100) THEN datetime('now') ELSE NULL END WHERE id=? AND customer_id=?").bind(e.invoiceId,e.customerId),
   // Extend only on the full-paid transition in this transaction. The
   // reference reservation above makes retries unable to extend twice.
   // Use the invoice's package duration, never a fixed 30-day assumption.
   db.prepare(`UPDATE customers
     SET expire_date=date(MAX(COALESCE(date(expire_date),date('now','+6 hours')),date('now','+6 hours')),
       '+' || (SELECT p.duration_days FROM invoices i JOIN packages p ON p.id=i.package_id WHERE i.id=? AND i.customer_id=customers.id) || ' days'),
       updated_at=datetime('now')
     WHERE id=? AND archived_at IS NULL AND COALESCE(is_vip,0)=0
       AND (expire_date IS NULL OR trim(expire_date)='' OR date(expire_date) IS NOT NULL)
       AND EXISTS(SELECT 1 FROM invoices i JOIN packages p ON p.id=i.package_id
         WHERE i.id=? AND i.customer_id=customers.id AND i.archived_at IS NULL AND i.status='paid'
           AND i.package_id=customers.package_id AND typeof(p.duration_days)='integer' AND p.duration_days BETWEEN 1 AND 3650)
       AND EXISTS(SELECT 1 FROM payments WHERE transaction_id=? AND customer_id=customers.id AND payment_status='completed')`)
    .bind(e.invoiceId,e.customerId,e.invoiceId,paymentKey),
   db.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) VALUES(?,'in',?,'BDT','customer_payment','payment',CAST("+paymentLookup+" AS TEXT),'Verified provider payment',NULL)").bind(accounts[0].id,e.amount,paymentKey),
   db.prepare("UPDATE payment_checkout_attempts SET status='settled',updated_at=datetime('now') WHERE id=? AND status='verified'").bind(order.id),
   db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'payment.settlement.auto_settled','payments','payment',CAST("+paymentLookup+" AS TEXT),?)").bind(paymentKey,audit({gateway:e.gateway,amount:e.amount,order_id:order.id,customer_id:e.customerId}))
  ]);
 }catch{
  throw new SettlementError("Duplicate reference or settlement conflict; review existing record before retrying",409);
 }
 const invoice=await db.prepare("SELECT status FROM invoices WHERE id=? AND customer_id=?").bind(e.invoiceId,e.customerId).first<{status:string}>();
 return {status:"auto_settled" as const,invoice_status:invoice?.status,payment_reference:paymentKey,customer_id:e.customerId};
}

/** Named façade for future verified merchant adapters and the existing Billing UI. */
export const PaymentSettlementEngine={
 getSettlementMode,
 processIncomingPayment,
 executeFinalSettlement,
 rejectManualSettlement,
} as const;
