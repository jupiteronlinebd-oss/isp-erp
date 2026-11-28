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
 const code=rawCode.trim();
 if(!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(code))
  return {matched:false as const,reason:"invalid_code" as const};
 const rows=await db.prepare(
  "SELECT id,client_code FROM customers WHERE client_code=? COLLATE NOCASE AND archived_at IS NULL LIMIT 2"
 ).bind(code).all<{id:number;client_code:string}>();
 const matches=rows.results||[];
 if(matches.length!==1)
  return {matched:false as const,reason:matches.length?"ambiguous_code" as const:"unknown_code" as const};
 return {matched:true as const,customerId:matches[0].id,customerCode:matches[0].client_code};
}


/**
 * Resolve an outstanding invoice for a PayBill customer code without posting
 * funds. A verified provider transaction must still bind the selected invoice
 * and amount before the settlement engine can be invoked.
 */
export async function resolvePaybillOutstandingInvoices(db:D1Database,rawCode:string,customerAllowed?:(customerId:number)=>Promise<boolean>){
 const customer=await resolvePaybillCustomerCode(db,rawCode);
 if(!customer.matched)return {...customer,invoices:[]};
 // Authorize the resolved customer before querying any invoice data.
 if(customerAllowed&&!(await customerAllowed(customer.customerId)))return {matched:false as const,reason:"unknown_code" as const,invoices:[]};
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
 // No trusted merchant order/checkout attempt table is deployed yet.
 // Never assume invoice ID or a browser-supplied order ID is gateway proof.
 throw new SettlementError("Provider order verification adapter not configured; settlement disabled",503);
}


/**
 * Legacy PayBill compatibility contract. These are the only observed, complete
 * paths; an unknown/redacted path is not registered. Provider payloads, signing
 * rules and response codes must come from the merchant's official contract.
 * No live callback is enabled by this layer.
 */
export const LEGACY_PAYBILL_ENDPOINTS=[
 {path:"/api/bkash-billquery",method:"GET",gateway:"bkash",kind:"query"},
 {path:"/api/nagad-billquery",method:"GET",gateway:"nagad",kind:"query"},
 {path:"/api/bkashPaymentNotification",method:"POST",gateway:"bkash",kind:"notification"},
] as const;
export type LegacyPaybillEndpoint=(typeof LEGACY_PAYBILL_ENDPOINTS)[number];

type VerifiedLegacyMerchant={
 // These fields must be resolved by the trusted server adapter, never from a
 // caller-supplied tenant header, customer code, DB identifier or merchant ID.
 // db must be the independently provisioned tenant's verified business binding.
 db:D1Database;tenantId:string;verifiedHost:string;merchantAccountId:number;
 environment:"sandbox"|"live";provider:"BKASH_PAYBILL"|"NAGAD_PAYBILL"|"bkash";
};
type VerifiedLegacyIntent=VerifiedLegacyMerchant & (
 {kind:"query";customerCode:string} |
 {kind:"notification";payment:VerifiedIncomingPayment}
);
type PaybillInquiry=Awaited<ReturnType<typeof resolvePaybillOutstandingInvoices>>;

export interface LegacyPaybillAdapter {
 // Implement only after official provider onboarding: authenticate query calls,
 // verify notification signatures AND independently query provider transaction
 // status, bind verified tenant host and merchant/checkout ownership. Return
 // null for any failed verification. Do not log or persist raw credentials.
 verify(request:Request,endpoint:LegacyPaybillEndpoint):Promise<VerifiedLegacyIntent|null>;
 // Provider-specific response encoding requires the approved wire contract.
 encodeQuery(result:PaybillInquiry,endpoint:LegacyPaybillEndpoint):Response;
 encodeNotification(result:unknown,endpoint:LegacyPaybillEndpoint):Response;
}

const compatibilityError=(status:number,code:string)=>Response.json(
 {success:false,error:code},{status,headers:{"Cache-Control":"no-store"}}
);
function noCache(response:Response){
 const headers=new Headers(response.headers);
 headers.set("Cache-Control","no-store");
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
async function verifiedMerchantScope(verified:VerifiedLegacyMerchant,endpoint:LegacyPaybillEndpoint){
 // The first increment is sandbox-only, even if an adapter is installed.
 // Never infer a merchant from an arbitrary request parameter.
 if(verified.environment!=="sandbox"||!verified.tenantId.trim()||!legalId(verified.merchantAccountId))
  return null;
 const expected=endpoint.gateway==="bkash"?"BKASH_PAYBILL":"NAGAD_PAYBILL";
 if(verified.provider!==expected&&!(endpoint.kind==="notification"&&endpoint.gateway==="bkash"&&verified.provider==="bkash"))
  return null;
 return verified.db.prepare(
  "SELECT branch_id,pop_id FROM payment_merchant_accounts WHERE id=? AND provider=? AND environment=? AND status='verified'"
 ).bind(verified.merchantAccountId,verified.provider,verified.environment).first<{branch_id:number;pop_id:number|null}>();
}
async function inMerchantScope(db:D1Database,customerId:number,scope:{branch_id:number;pop_id:number|null}){
 const link=await linkedCustomerRouter(db,customerId);
 return Boolean(link&&legalId(scope.branch_id)&&link.branch_id===scope.branch_id&&
  (scope.pop_id===null||link.pop_id===scope.pop_id));
}

/** Server-only compatibility boundary. No adapter is configured by the public
 * routes until official authentication, tenant host binding, merchant scope,
 * and response formats have been verified. The existing settlement core is
 * still the only allowed financial writer and remains fail-closed.
 */
export async function dispatchLegacyPaybillRequest(request:Request,adapter?:LegacyPaybillAdapter):Promise<Response|null>{
 const url=new URL(request.url);
 const endpoint=LEGACY_PAYBILL_ENDPOINTS.find(e=>e.path===url.pathname);
 if(!endpoint)return null;
 if(request.method!==endpoint.method){
  return new Response(null,{status:405,headers:{Allow:endpoint.method,"Cache-Control":"no-store"}});
 }
 if(!adapter)return compatibilityError(503,"provider_contract_not_configured");
 try{
  const verified=await adapter.verify(request,endpoint);
  if(!verified||verified.kind!==endpoint.kind||verified.verifiedHost!==url.hostname||url.protocol!=="https:")
   return compatibilityError(401,"provider_verification_required");
  const scope=await verifiedMerchantScope(verified,endpoint);
  if(!scope)return compatibilityError(403,"merchant_scope_not_verified");
  const db=verified.db;
  if(verified.kind==="query"){
   const result=await resolvePaybillOutstandingInvoices(db,verified.customerCode,
    customerId=>inMerchantScope(db,customerId,scope));
   // Do not distinguish unknown, ambiguous and out-of-scope customer codes in
   // a provider response. A branch-scoped merchant must not enumerate others.
   return noCache(adapter.encodeQuery(result.matched?result:{matched:false,reason:"unknown_code",invoices:[]},endpoint));
  }
  const payment=verified.payment;
  if(payment.gateway!==endpoint.gateway||payment.verifiedByServer!==true||
     payment.currency!=="BDT"||!legalId(payment.customerId)||!legalId(payment.invoiceId)||
     !money(payment.amount)||!payment.verificationSource?.startsWith("provider-server-verify:")||
     !(await inMerchantScope(db,payment.customerId,scope)))
   return compatibilityError(403,"provider_verification_required");
  // Reuse the existing unique checkout attempt / provider-transaction identity,
  // not a new ledger or an unverified transaction ID from the callback.
  const attempt=await db.prepare(
   "SELECT id FROM payment_checkout_attempts WHERE internal_order_id=? AND merchant_account_id=? AND gateway=? "+
   "AND customer_id=? AND invoice_id=? AND amount_minor=? AND currency=? AND environment=? "+
   "AND provider_transaction_id=? AND status='verified' AND verified_at IS NOT NULL"
  ).bind(payment.internalOrderId,verified.merchantAccountId,payment.gateway,payment.customerId,
   payment.invoiceId,Math.round(payment.amount*100),payment.currency,verified.environment,payment.transactionId).first<{id:number}>();
  if(!attempt)return compatibilityError(409,"verified_checkout_attempt_required");
  // The canonical engine currently returns 503, even with verified input.
  // Never synthesize an acknowledgement, update an invoice, or renew service.
  const result=await processIncomingPayment(db,payment);
  return noCache(adapter.encodeNotification(result,endpoint));
 }catch(error){
  return compatibilityError(error instanceof SettlementError?error.status:503,"provider_processing_unavailable");
 }
}

/** Named façade for future verified merchant adapters and the existing Billing UI. */
export const PaymentSettlementEngine={
 dispatchLegacyPaybillRequest,
 getSettlementMode,
 processIncomingPayment,
 executeFinalSettlement,
 rejectManualSettlement,
} as const;
