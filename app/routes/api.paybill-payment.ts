import {noteOverviewFailure} from "../lib/overview-failures.server";
import {readPaymentPolicy,permitsGateway,permitsFeature,permitsMerchantPortal,merchantPortalScopeSql,merchantPortalScopeBindings} from "../lib/payment-tenant-policy.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {verifyProviderPayment,unavailableInquiryAdapter,type MerchantIdentity,type PaymentClaim,type InquiryAdapter} from "../lib/payment-provider-verification.server";
import {decryptMerchant,type MerchantEnvelope} from "../lib/payment-merchant-vault.server";
import {settleCommercialPaybill,type CommercialPaybillEnv} from "../lib/saas-paybill.server";
import {saveVerifiedUnmatchedPaybill,settleMatchedProviderPayment} from "../lib/payment-unmatched-provider.server";
import {SettlementError,PaymentSettlementEngine,resolvePaybillCustomerCode,getPaymentSettlementScope,merchantReceivesCustomer,directMerchantFence} from "../lib/payment-settlement.server";

/** Observed legacy payload shape. Shape validation is NOT proof of payment.
 * Independent provider inquiry remains required before any financial write.
 */
const common=["dateTime","channel","debitMSISDN","creditOrganizationName","creditShortCode","transaction_id","transaction_status","transactionType","amount","currency","client_code"] as const;
const paths:Readonly<Record<string,readonly string[]>>={
 "/api/bkash-billpayment":common,
 "/api/nagad-billpayment":[...common,"transaction_reference","remarks"],
};
const reply=(status:number,message:string)=>Response.json({Status:"Failed",Status_Code:String(status),Status_Msg:message},{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
const received=()=>Response.json({Status:"Success",Status_Code:"200",Status_Msg:"Payment Received Successfully"},{status:200,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
// These are the existing engine's financial-data review denials, after its
// merchant/order/mode admission. Other 409s remain conflicts, never receipts.
const accountingReviewReason=(error:unknown)=>error instanceof SettlementError&&error.status===409
 ? /^Invoice allocations require review: (invalid_invoice_amount|invalid_paid_cache|invalid_allocation|unexplained_opening_balance|legacy_paid_without_allocation|over_reserved_invoice)$/.exec(error.message)?.[1]??null
 : null;
// Only a reviewed server-owned provider adapter may replace this fail-closed
// boundary. Never derive independent evidence from the incoming callback.
const liveInquiry:InquiryAdapter=unavailableInquiryAdapter;
// Match the encrypted merchant API key without early byte mismatch exits.
async function matchesApiKey(received:string,expected:string):Promise<boolean>{
 if(!received||!expected||received.length>8192||expected.length>8192)return false;
 const enc=new TextEncoder();
 const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(received)),crypto.subtle.digest("SHA-256",enc.encode(expected))]);
 const x=new Uint8Array(a),y=new Uint8Array(b);let diff=0;
 for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
 return diff===0;
}
const maxBytes=16384;
async function boundedJson(request:Request):Promise<unknown>{
 if(!request.body)throw new Error("Missing body");
 const reader=request.body.getReader(),bytes=new Uint8Array(maxBytes);let total=0;
 try{
  while(true){const item=await reader.read();if(item.done)break;
   if(total+item.value.byteLength>maxBytes){void reader.cancel().catch(()=>{});throw new Error("Payload too large");}
   bytes.set(item.value,total);total+=item.value.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,total)));
 }finally{reader.releaseLock();}
}
export function validatePaybillPayload(input:unknown,fields:readonly string[]):boolean{
 if(!input||typeof input!=="object"||Array.isArray(input))return false;
 const row=input as Record<string,unknown>;
 if(Object.keys(row).length!==fields.length||!fields.every(key=>Object.hasOwn(row,key)&&typeof row[key]==="string"&&(row[key] as string).length<=1024))return false;
 const tx=String(row.transaction_id),amount=String(row.amount);
 if(!/^[A-Za-z0-9._/-]{4,100}$/.test(tx)||!/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(amount))return false;
 if(Number(amount)<=0||Number(amount)>100000000||row.currency!=="BDT")return false;
 return Boolean(String(row.client_code).trim())&&String(row.client_code).length<=64&&Boolean(String(row.creditShortCode).trim());
}
export async function loader(_args:LoaderFunctionArgs){return reply(405,"POST required");}
type PaymentEnv=AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;PAYBILL_PAYMENT_ORIGIN?:string;PAYBILL_PAYMENT_AUTH_CONTRACT?:string;PAYBILL_PAYMENT_ENVIRONMENT?:string;PAYBILL_PAYMENT_VERIFICATION_MODE?:string};
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return reply(405,"POST required");
 const path=new URL(request.url).pathname;
 if(path==="/api/merchant-payment/webhook"){
  // Merchant/QR schema and signed verification contract have not been captured.
  // Never infer that a reference, sender number or callback body proves funds.
  return reply(503,"Merchant payment verification not configured");
 }
 const fields=paths[path];
 if(!fields)return reply(404,"Unknown payment provider");
 if(!request.headers.get("authorization"))return reply(401,"Unauthorized");
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return reply(415,"JSON required");
 let payload:unknown;try{payload=await boundedJson(request);}catch{return reply(400,"Invalid or oversized JSON");}
 if(!validatePaybillPayload(payload,fields))return reply(400,"Invalid payment payload");
 const env=context.cloudflare.env as PaymentEnv,url=new URL(request.url);
 const environment=env.PAYBILL_PAYMENT_ENVIRONMENT;
 // Explicit opt-in only after the provisioned merchant confirms exact header semantics.
 if(url.protocol!=="https:"||url.origin!==env.PAYBILL_PAYMENT_ORIGIN||
    env.PAYBILL_PAYMENT_AUTH_CONTRACT!=="exact-header-v1"||
    (environment!=="sandbox"&&environment!=="live")||!env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)
  return reply(503,"Provider payment authentication not configured");
 let authorizedLive=false;
 const reportFailure=()=>{if(authorizedLive)context.cloudflare.ctx?.waitUntil(noteOverviewFailure(env,"paybill"));};
 const row=payload as Record<string,string>;
 const provider=path==="/api/bkash-billpayment"?"BKASH_PAYBILL":"NAGAD_PAYBILL";
 const policy=await readPaymentPolicy(env);
 if(!permitsGateway(policy,provider)||!permitsFeature(policy,"auto_settlement_renewal")||(environment==="live"&&!permitsFeature(policy,"live_mode")))return reply(403,"Payment denied by central policy");
 const authorization=request.headers.get("authorization")||"";
 if(authorization.length>8192)return reply(401,"Unauthorized");
 try{
  const merchants=(await env.DB.prepare("SELECT id,provider,branch_id,pop_id,environment,account_name,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE provider=? AND environment=? AND status='verified' AND activation_at_ms IS NOT NULL AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?) LIMIT 101").bind(provider,environment,Date.now(),Date.now()).all<MerchantEnvelope & {id:number}>()).results||[];
  if(merchants.length>100)return reply(503,"Merchant configuration requires review");
  const defaultMode=env.PAYBILL_PAYMENT_VERIFICATION_MODE;
  if(defaultMode!=="callback"&&defaultMode!=="inquiry")return reply(503,"Provider verification mode not configured");
  const claim:PaymentClaim={
   provider:provider==="BKASH_PAYBILL"?"bkash":"nagad",
   transaction_id:row.transaction_id,creditShortCode:row.creditShortCode,
   transaction_status:row.transaction_status,amount:row.amount,currency:row.currency,client_code:row.client_code
  };
  const candidates=[];
  for(const merchant of merchants){
   const secret=await decryptMerchant(merchant,env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY);
   const identity:MerchantIdentity={provider:claim.provider,merchantId:merchant.id,
    creditShortCode:secret.creditShortCode||"",authorizationToken:secret.authorizationToken||"",environment};
   const mode=secret.verificationMode||defaultMode;
   if(mode!=="callback"&&mode!=="inquiry")continue;
   // The captured POST shape did not contain an API key. A separate header
   // is required for the new Mode A contract; never accept conflicting keys.
   if(mode==="callback"){
    if(secret.verificationMode!=="callback")continue;
    const header=request.headers.get("apiKey")||"";
    const alternate=request.headers.get("X-API-Key")||"";
    if(header&&alternate&&header!==alternate)continue;
    if(!await matchesApiKey(header||alternate,secret.apiKey||""))continue;
   }
   // No fixture or inquiry adapter may originate from callback JSON.
   const verification=await verifyProviderPayment({claim,merchant:identity,authorization,mode,inquiry:liveInquiry});
   if(verification.kind!=="rejected"||verification.status!==401)candidates.push({verification,identity});
  }
  if(candidates.length!==1)return reply(401,"Unauthorized");
  const {verification,identity}=candidates[0];
  // A unique candidate has already passed the server-owned merchant credentials.
  authorizedLive=identity.environment==="live";
  if(verification.kind==="rejected"){if(verification.status>=500)reportFailure();return reply(verification.status,verification.reason);}
  // Explicit dedicated issuer merchants only. Never route a SaaS payment into
  // ISP customer matching, and never substitute browser data for verification.
  const commercial=await settleCommercialPaybill(env as CommercialPaybillEnv,identity,claim,verification);
  if(commercial){if(commercial.status>=500)reportFailure();return commercial.status===200?received():reply(commercial.status,commercial.message);}
  if((context as {commercialPaybillOnly?:boolean}).commercialPaybillOnly===true)return reply(403,"Dedicated commercial merchant required");
  // The installation owner confirms the aggregator's authenticated callback
  // contract. Only the explicit encrypted merchant Mode A, verified live
  // merchant, exact HTTPS origin, token, API key, shortcode and success
  // status can reach this branch. Do not disguise callback evidence as inquiry.
  if(verification.kind==="callback_authenticated"){
   if(identity.environment!=="live"||verification.transactionId!==claim.transaction_id)return reply(403,"Live callback required");
   const match=await resolvePaybillCustomerCode(env.DB,claim.client_code);
   const tx=claim.transaction_id,reference=tx.toLowerCase(),amount=Number(claim.amount);
   // Preserve authenticated direct receipts even when no unambiguous invoice
   // can be selected. This is the existing Attention Required workflow.
   const review=async(reason:string,order?:{internalOrderId:string;invoiceId:number;customerId:number;policyBranch:number;customerBranch:number|null;customerPop:number|null})=>{
    const receipt="UNM-"+crypto.randomUUID();
    try{
     await env.DB.batch([
      ...(order?[env.DB.prepare("UPDATE payment_checkout_attempts SET status='review',updated_at=datetime('now') WHERE internal_order_id=? AND merchant_account_id=? AND gateway=? AND invoice_id=? AND customer_id=? AND amount_minor=? AND provider_transaction_id=? AND currency='BDT' AND environment='live' AND status='verified' AND verified_at IS NOT NULL AND EXISTS(SELECT 1 FROM payment_merchant_accounts m WHERE m.id=payment_checkout_attempts.merchant_account_id AND m.provider=? AND m.environment='live' AND m.status='verified' AND m.activation_at_ms<=CAST(strftime('%s','now') AS INTEGER)*1000 AND (m.expiry_at_ms IS NULL OR m.expiry_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000) AND m.branch_id=? AND (m.pop_id IS NULL OR m.pop_id IS ?) AND "+directMerchantFence+" AND "+merchantPortalScopeSql+" AND (SELECT enabled FROM payment_gateway_scopes s WHERE s.provider=m.provider AND s.branch_id=m.branch_id AND s.portal='customer' AND (s.pop_id IS NULL OR s.pop_id IS ?) ORDER BY CASE WHEN s.pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1)=1) AND EXISTS(SELECT 1 FROM payment_gateway_settlement_modes WHERE gateway=? AND settlement_mode='auto')")
       .bind(order.internalOrderId,identity.merchantId,claim.provider,order.invoiceId,order.customerId,Math.round(amount*100),tx,provider,order.policyBranch,order.customerPop,order.customerBranch,order.customerBranch,order.customerBranch,order.customerPop,...merchantPortalScopeBindings(env,"customer_portal",null,null),order.customerPop,claim.provider)]:[]),
      // source_type is required by the existing registry. If an order changed
      // after verification, abort this whole review batch before retaining it.
      env.DB.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(?,"+(order?"CASE WHEN changes()=1 THEN 'unmatched_payment' ELSE NULL END":"'unmatched_payment'")+",?)").bind(reference,receipt),
      env.DB.prepare("INSERT INTO unmatched_payments(receipt_number,entered_customer_code,amount,payment_method,transaction_reference,payer_phone,notes,status,created_by) VALUES(?,?,?,?,?,?,?,'unmatched',NULL)").bind(receipt,claim.client_code,amount,claim.provider,tx,row.debitMSISDN,JSON.stringify({merchant_account_id:identity.merchantId,verification_source:"provider-server-verify:authenticated-callback",match_reason:reason,...(order?{internal_order_id:order.internalOrderId}:{})})),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'payment.unmatched.provider_verified','payments','unmatched_payment',?,?)").bind(receipt,JSON.stringify({merchant_account_id:identity.merchantId,reason}))
     ]);
     return received();
    }catch{return reply(409,"Receipt conflict; reconciliation required");}
   };
   if(await env.DB.prepare("SELECT 1 FROM payment_reference_registry WHERE normalized_reference=? UNION ALL SELECT 1 FROM payments WHERE lower(trim(transaction_id))=? OR lower(trim(reference))=? LIMIT 1").bind(reference,reference,reference).first())return reply(409,"Transaction already recorded");
   // A known provider transaction is already bound to its exact order. Check
   // that binding before any no-customer/no-invoice review fallback can run.
   const boundOrder=await env.DB.prepare("SELECT merchant_account_id,customer_id,amount_minor,currency,environment,status,verified_at FROM payment_checkout_attempts WHERE gateway=? AND provider_transaction_id=? LIMIT 1").bind(claim.provider,tx).first<{merchant_account_id:number;customer_id:number;amount_minor:number;currency:string;environment:string;status:string;verified_at:string|null}>();
   if(boundOrder&&(!match.matched||boundOrder.customer_id!==match.customerId||boundOrder.merchant_account_id!==identity.merchantId||boundOrder.amount_minor!==Math.round(amount*100)||boundOrder.currency!=="BDT"||boundOrder.environment!=="live"||boundOrder.status!=="verified"||!boundOrder.verified_at))return reply(409,"Verified receipt conflict");
   if(!match.matched)return review(match.reason);
   const scope=await getPaymentSettlementScope(env.DB,match.customerId,null);
   const merchant=merchants.find(m=>m.id===identity.merchantId);
   const policyBranch=merchant?await merchantReceivesCustomer(env.DB,merchant.id,scope.branch_id,scope.pop_id):null;
   if(!policyBranch)return review("merchant_scope_mismatch");
   if(!await permitsMerchantPortal(env,identity.merchantId,"customer_portal",policyBranch,scope.pop_id,null))return review("merchant_portal_scope_denied");
   const orders=(await env.DB.prepare("SELECT internal_order_id,invoice_id FROM payment_checkout_attempts WHERE merchant_account_id=? AND gateway=? AND environment='live' AND status='verified' AND verified_at IS NOT NULL AND provider_transaction_id=? AND customer_id=? AND amount_minor=? AND currency='BDT' LIMIT 2")
    .bind(identity.merchantId,claim.provider,tx,match.customerId,Math.round(amount*100)).all<{internal_order_id:string;invoice_id:number}>()).results||[];
   if(!orders.length){
    // Direct PayBill has no prior checkout. Record the authenticated receipt
    // as a verified internal order only for a uniquely payable invoice.
    const invoices=(await env.DB.prepare("SELECT i.id FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('pending','completed')),0))*100)>=? LIMIT 2").bind(match.customerId,Math.round(amount*100)).all<{id:number}>()).results||[];
    if(invoices.length!==1)return review("no_unique_payable_invoice");
    const internalOrderId="PAYBILL-"+crypto.randomUUID();
    await env.DB.prepare("INSERT OR IGNORE INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,currency,environment,status,provider_transaction_id,verified_at) VALUES(?,?,?,?,?,?,'BDT','live','verified',?,datetime('now'))").bind(internalOrderId,identity.merchantId,claim.provider,match.customerId,invoices[0].id,Math.round(amount*100),tx).run();
    const persisted=await env.DB.prepare("SELECT internal_order_id,invoice_id FROM payment_checkout_attempts WHERE merchant_account_id=? AND gateway=? AND provider_transaction_id=? AND customer_id=? AND invoice_id=? AND amount_minor=? AND environment='live' AND currency='BDT' AND status='verified' AND verified_at IS NOT NULL").bind(identity.merchantId,claim.provider,tx,match.customerId,invoices[0].id,Math.round(amount*100)).first<{internal_order_id:string;invoice_id:number}>();
    if(!persisted)return reply(409,"Verified receipt conflict");
    orders.push(persisted);
   }
   if(orders.length!==1)return review("ambiguous_order");
   let settled:Awaited<ReturnType<typeof PaymentSettlementEngine.processIncomingPayment>>;
   try{
    settled=await PaymentSettlementEngine.processIncomingPayment(env,{
     gateway:claim.provider,invoiceId:orders[0].invoice_id,customerId:match.customerId,amount:Number(claim.amount),
     transactionId:claim.transaction_id,verificationSource:"provider-server-verify:authenticated-callback",
     senderNumber:row.debitMSISDN,enteredCustomerCode:claim.client_code,
     verifiedByServer:true,currency:"BDT",internalOrderId:orders[0].internal_order_id
    });
   }catch(error){
    const reason=accountingReviewReason(error);
    if(!reason)throw error;
    return review("accounting_"+reason,{internalOrderId:orders[0].internal_order_id,invoiceId:orders[0].invoice_id,customerId:match.customerId,policyBranch,customerBranch:scope.branch_id,customerPop:scope.pop_id});
   }
   if(settled.status!=="auto_settled"||(settled.invoice_status!=="paid"&&settled.invoice_status!=="partial")){reportFailure();return reply(503,"Settlement not confirmed");}
   return received();
  }
  if(verification.kind!=="live_verified"||identity.environment!=="live")return reply(503,"Independent live transaction verification required");
  const input={claim,merchant:identity,authorization,inquiry:liveInquiry,senderNumber:row.debitMSISDN};
  // The canonical intake independently verifies and reserves unmatched
  // references. A matched result does not post any money by itself.
  const intake=await saveVerifiedUnmatchedPaybill(env,input);
  if(intake.kind==="rejected")return reply(intake.status,intake.reason);
  if(intake.kind==="duplicate")return reply(409,"Transaction already recorded; reconciliation required");
  if(intake.kind==="unmatched")return received();
  // Resolve only a previously verified, merchant-bound order from the
  // isolated business DB; never manufacture an order from callback fields.
  const orders=(await env.DB.prepare("SELECT internal_order_id FROM payment_checkout_attempts WHERE merchant_account_id=? AND gateway=? AND environment='live' AND status='verified' AND verified_at IS NOT NULL AND provider_transaction_id=? AND customer_id=? AND amount_minor=? AND currency='BDT' LIMIT 2")
   .bind(identity.merchantId,claim.provider,claim.transaction_id,intake.customerId,Math.round(Number(claim.amount)*100)).all<{internal_order_id:string}>()).results||[];
  if(orders.length!==1)return reply(409,"Verified order binding required; reconciliation required");
  const settled=await settleMatchedProviderPayment(env,{...input,internalOrderId:orders[0].internal_order_id});
  if(settled.status!=="auto_settled"||(settled.invoice_status!=="paid"&&settled.invoice_status!=="partial")){reportFailure();return reply(503,"Settlement not confirmed");}
  return received();
 }catch(error){
  if(!(error instanceof SettlementError)||error.status>=500)reportFailure();
  if(error instanceof SettlementError)return reply(error.status,error.message);
  return reply(503,"Merchant verification or settlement temporarily unavailable");
 }
}
