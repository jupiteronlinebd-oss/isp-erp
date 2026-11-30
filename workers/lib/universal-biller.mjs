// Provider catalog and isolated synthetic Biller adapter. No network or live settlement.
// Provider field maps are fixture contracts, NOT undocumented merchant API specifications.
export const BILLER_PROVIDERS=Object.freeze([
 'BKASH_PAYBILL','NAGAD_PAYBILL','ROCKET_PAYBILL','UPAY_PAYBILL','TAP_PAYBILL',
 'EKPAY_PAYBILL','SSL_COMMERZ_PAYBILL','SHURJOPAY_PAYBILL',
 'NEXUSPAY_PAYBILL','CITYTOUCH_PAYBILL','BRAC_ASTHA_PAYBILL','EBL_SKYBANKING_PAYBILL',
 'CELLFIN_PAYBILL','MTB_SMART_BANKING_PAYBILL','BBPS_PAYBILL','CUSTOM_BILLER'
]);
export const BANGLA_QR_PROVIDERS=Object.freeze(['BANGLA_QR_SSL_COMMERZ','BANGLA_QR_CITY_BANK','BANGLA_QR_BRAC_BANK','BANGLA_QR_EBL','BANGLA_QR_DBBL','BANGLA_QR_MTB','BANGLA_QR_CUSTOM']);
const enc=new TextEncoder();
const safeId=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(s);
const validAmount=n=>Number.isSafeInteger(n)&&n>0&&n<=9999999999;
const own=(o,k)=>o!==null&&typeof o==='object'&&Object.hasOwn(o,k);
const names=['customerCode','invoiceId','orderId','merchantId','trxId','amountMinor','currency','status'];
export function validateBillerMapping(mapping){
 if(!mapping||!['json','xml'].includes(mapping.format)||!mapping.fields||Object.keys(mapping.fields).length!==names.length)throw Error('Invalid Biller mapping');
 const paths=names.map(k=>mapping.fields[k]);
 if(paths.some(p=>typeof p!=='string'||p.length>120||!p.split('.').every(k=>/^[A-Za-z_][A-Za-z0-9_-]{0,39}$/.test(k)&&!['__proto__','prototype','constructor'].includes(k)))||new Set(paths).size!==paths.length)throw Error('Invalid Biller field paths');
 return mapping;
}
// Strict subset: scalar XML elements only, no attributes, DTD, entity expansion,
// namespaces, mixed text, repeated names or executable mapping expressions.
function parseScalarXml(raw){
 const root=Object.create(null),stack=[{obj:root,name:null}];let pos=0;
 while(pos<raw.length){
  const rest=raw.slice(pos),ws=/^\s+/.exec(rest);if(ws){pos+=ws[0].length;continue;}
  const close=/^<\/([A-Za-z_][A-Za-z0-9_-]{0,39})>/.exec(rest);
  if(close){if(stack.length<2||stack.at(-1).name!==close[1])throw Error('Invalid XML close');stack.pop();pos+=close[0].length;continue;}
  const tag=/^<([A-Za-z_][A-Za-z0-9_-]{0,39})>/.exec(rest);
  if(!tag||stack.length>8||['__proto__','constructor','prototype'].includes(tag[1]))throw Error('Unsupported XML');
  const parent=stack.at(-1).obj;if(own(parent,tag[1]))throw Error('Duplicate XML field');pos+=tag[0].length;
  const text=/^([^<>&]*)(<\/([A-Za-z_][A-Za-z0-9_-]{0,39})>)/.exec(raw.slice(pos));
  if(text&&text[3]===tag[1]){parent[tag[1]]=text[1].trim();pos+=text[0].length;continue;}
  const obj=Object.create(null);parent[tag[1]]=obj;stack.push({obj,name:tag[1]});
 }
 if(stack.length!==1||Object.keys(root).length!==1)throw Error('Invalid XML document');return root;
}
export function decodeBillerPayload(raw,mapping,operation){
 validateBillerMapping(mapping);if(typeof raw!=='string'||enc.encode(raw).length>16384||!['fetch-bill','pay-bill'].includes(operation))throw Error('Invalid Biller request');
 const root=mapping.format==='json'?JSON.parse(raw):parseScalarXml(raw);
 const out=Object.create(null);
 for(const k of names){let v=root;for(const segment of mapping.fields[k].split('.')){v=own(v,segment)?v[segment]:undefined;}out[k]=v;}
 if(!safeId(out.customerCode)||!safeId(out.merchantId))throw Error('Invalid inquiry identity');
 if(operation==='pay-bill'){
  if(typeof out.amountMinor==='string'&&/^[1-9][0-9]{0,9}$/.test(out.amountMinor))out.amountMinor=Number(out.amountMinor);
  if(!safeId(out.invoiceId)||!safeId(out.orderId)||!safeId(out.trxId)||!validAmount(out.amountMinor)||out.currency!=='BDT'||out.status!=='success')throw Error('Invalid settlement fields');
 }
 return out;
}
export const MOCK_JSON_MAPPING=Object.freeze({format:'json',fields:Object.freeze(Object.fromEntries(names.map(n=>[n,n])))});
// HMAC-SHA256 protocol is only for isolated mocks/custom sandbox development.
// Live merchant algorithms and independent verification must follow provider contracts.
function mockMessage(scope,operation,ts,nonce,raw){return enc.encode(JSON.stringify(['erp-biller-mock-v1',scope.tenantId,scope.provider,scope.accountRef,operation,ts,nonce,raw]));}
function assertMockScope(scope){if(!scope||scope.environment!=='sandbox'||scope.synthetic!==true||!safeId(scope.tenantId)||!safeId(scope.accountRef)||!BILLER_PROVIDERS.includes(scope.provider)&&!BANGLA_QR_PROVIDERS.includes(scope.provider))throw Error('Synthetic sandbox only');}
async function hmac(secret,usage){if(!(secret instanceof Uint8Array)||secret.length<32)throw Error('Invalid synthetic signing key');return crypto.subtle.importKey('raw',secret,{name:'HMAC',hash:'SHA-256'},false,[usage]);}
export async function signMockBiller(scope,secret,operation,ts,nonce,raw){assertMockScope(scope);return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',await hmac(secret,'sign'),mockMessage(scope,operation,ts,nonce,raw))),b=>b.toString(16).padStart(2,'0')).join('');}
export async function verifyMockBiller(scope,secret,operation,raw,{timestamp,nonce,signature,sourceIp,allowedIps=[],now=Date.now()}={}){
 assertMockScope(scope);if(!['fetch-bill','pay-bill'].includes(operation)||typeof raw!=='string'||enc.encode(raw).length>16384||!Number.isSafeInteger(timestamp)||!Number.isSafeInteger(now)||Math.abs(now-timestamp)>300000||!safeId(nonce)||typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature)||!Array.isArray(allowedIps)||(allowedIps.length&&!allowedIps.includes(sourceIp)))throw Error('Unauthorized mock request');
 const sig=Uint8Array.from(signature.match(/../g),s=>parseInt(s,16));
 if(!await crypto.subtle.verify('HMAC',await hmac(secret,'verify'),sig,mockMessage(scope,operation,timestamp,nonce,raw)))throw Error('Unauthorized mock request');
}
// The injected fixture store must never refer to the production DB or device queue.
// settleOnce must atomically lock provider trxId and the exact verified invoice/order;
// fixture effects prove only the sandbox contract, not the existing live ledger/ACK.
export function createMockBiller({scope,secret,merchantId,mapping=MOCK_JSON_MAPPING,store,verifyProvider}){
 assertMockScope(scope);if(!safeId(merchantId)||!store||typeof verifyProvider!=='function')throw Error('Invalid mock adapter');
 return async function handle(operation,raw,auth){
  await verifyMockBiller(scope,secret,operation,raw,auth);
  const request=decodeBillerPayload(raw,mapping,operation);
  if(request.merchantId!==merchantId)throw Error('Merchant mismatch');
  if(!await store.consumeNonce(scope,auth.nonce))throw Error('Replay');
  if(operation==='fetch-bill')return store.fetchBill(scope,request.customerCode);
  const verified=await verifyProvider(scope,request.orderId,request.trxId);
  if(!verified||verified.settlementAllowed===false||own(verified,'evidenceStatus')||verified.tenantId!==scope.tenantId||verified.provider!==scope.provider||verified.accountRef!==scope.accountRef||names.some(k=>verified[k]!==request[k]))throw Error('Independent provider verification mismatch');
  return store.settleOnce(scope,request);
 };
}
// EMV Merchant-Presented TLV. Conservative ASCII subset avoids ambiguous byte/character lengths.
export function crc16Ccitt(text){let crc=0xffff;for(const b of enc.encode(text)){crc^=b<<8;for(let i=0;i<8;i++)crc=((crc<<1)^((crc&0x8000)?0x1021:0))&0xffff;}return crc.toString(16).toUpperCase().padStart(4,'0');}
function tlv(tag,value){if(!/^\d{2}$/.test(tag)||typeof value!=='string'||! /^[\x20-\x7e]{1,99}$/.test(value))throw Error('Unsupported EMV TLV value');return tag+String(value.length).padStart(2,'0')+value;}
function parseTlv(raw){const tags=new Map();for(let p=0;p<raw.length;){const tag=raw.slice(p,p+2),len=raw.slice(p+2,p+4);if(!/^\d{2}$/.test(tag)||!/^\d{2}$/.test(len)||+len===0||p+4+Number(len)>raw.length||tags.has(tag))throw Error('Invalid or duplicate TLV');const v=raw.slice(p+4,p+4+Number(len));tlv(tag,v);tags.set(tag,v);p+=4+Number(len);}return tags;}
function encodeTlv(tags){return [...tags].map(([tag,v])=>tlv(tag,v)).join('');}
export function readBanglaQr(payload){
 if(typeof payload!=='string'||payload.length>512||!payload.startsWith('000201')||! /6304[0-9A-F]{4}$/.test(payload)||crc16Ccitt(payload.slice(0,-4))!==payload.slice(-4))throw Error('Invalid EMV CRC or format');
 const tags=parseTlv(payload);if([...tags.keys()].at(-1)!=='63'||tags.get('00')!=='01'||!['11','12'].includes(tags.get('01'))||tags.get('53')!=='050'||tags.get('58')!=='BD'||!/^\d{4}$/.test(tags.get('52')||'')||!tags.get('59')||tags.get('59').length>25||!tags.get('60')||tags.get('60').length>15||['55','56','57'].some(k=>tags.has(k)))throw Error('Unsupported Bangladesh merchant profile');
 const accounts=[...tags].filter(([k])=>+k>=2&&+k<=51);if(!accounts.length)throw Error('Acquirer account template required');
 for(const [k,v] of accounts)if(+k>=26&&!parseTlv(v).has('00'))throw Error('Merchant template GUI missing');
 if(tags.has('62'))parseTlv(tags.get('62'));
 if(tags.get('01')==='11'&&tags.has('54')||tags.get('01')==='12'&&!/^(?:0|[1-9]\d{0,7})\.\d{2}$/.test(tags.get('54')||'')||tags.get('54')==='0.00')throw Error('Invalid QR amount');
 return tags;
}
// Use an acquirer-issued STATIC template; never infer the routing sub-tags from BIN/MID.
// The approved dynamic profile must support 54 and 62/01. CRC is not payment proof.
export function buildBanglaQr(template,{amountMinor,invoiceReference,dynamicAllowed=false}={}){
 const tags=readBanglaQr(template);if(tags.get('01')!=='11')throw Error('Static acquirer template required');
 if(amountMinor===undefined&&invoiceReference===undefined)return template;
 if(dynamicAllowed!==true||!validAmount(amountMinor)||typeof invoiceReference!=='string'||! /^[A-Za-z0-9][A-Za-z0-9._/-]{0,24}$/.test(invoiceReference))throw Error('Unapproved dynamic invoice QR');
 const extra=parseTlv(tags.get('62')||'');if(extra.has('01')&&extra.get('01')!==invoiceReference)throw Error('Acquirer bill reference cannot be overwritten');extra.set('01',invoiceReference);
 tags.delete('63');tags.set('01','12');tags.set('54',`${Math.floor(amountMinor/100)}.${String(amountMinor%100).padStart(2,'0')}`);tags.set('62',encodeTlv(new Map([...extra].sort(([a],[b])=>a.localeCompare(b)))));
 const ordered=new Map([...tags].sort(([a],[b])=>a.localeCompare(b)));const prefix=encodeTlv(ordered)+'6304';const result=prefix+crc16Ccitt(prefix);readBanglaQr(result);return result;
}

// SSLCOMMERZ v4 Order Validation response contract, synthetic adapter only.
// https://developer.sslcommerz.com/doc/v4/
// The query callback represents an independently authenticated server-side
// validation request with the selected sandbox merchant, never an IPN body.
// No network transport, credential retrieval, ledger or activation occurs here.
export async function verifyMockSslcommerzOrder({scope,expected,validationId,queryValidation}){
 assertMockScope(scope);
 if(scope.provider!=='SSL_COMMERZ_PAYBILL'||typeof queryValidation!=='function'||!safeId(validationId)||validationId.length>50||
    !expected||expected.tenantId!==scope.tenantId||expected.provider!==scope.provider||expected.accountRef!==scope.accountRef||
    !['customerCode','invoiceId','orderId','merchantId','trxId'].every(k=>safeId(expected[k]))||
    expected.orderId.length>30||expected.trxId.length>80||!validAmount(expected.amountMinor)||expected.currency!=='BDT')throw Error('Invalid synthetic SSLCommerz order');
 // Snapshot immutable expected fields before awaiting the independent query.
 const order=Object.freeze(Object.fromEntries(['tenantId','provider','accountRef','customerCode','invoiceId','orderId','merchantId','trxId','amountMinor','currency'].map(k=>[k,expected[k]])));
 const context=Object.freeze({tenantId:order.tenantId,provider:order.provider,accountRef:order.accountRef,environment:'sandbox',synthetic:true});
 const receipt=await queryValidation(context,validationId);
 // Strict decimal strings prevent floating point, exponent and rounding errors.
 const minor=v=>typeof v==='string'&&/^(?:0|[1-9][0-9]{0,7})\.[0-9]{2}$/.test(v)?Number(v.replace('.','')):NaN;
 if(!receipt||!['VALID','VALIDATED'].includes(receipt.status)||receipt.tran_id!==order.orderId||
    receipt.val_id!==validationId||receipt.bank_tran_id!==order.trxId||
    receipt.currency!=='BDT'||minor(receipt.amount)!==order.amountMinor||
    (receipt.risk_level!=='0'&&receipt.risk_level!==0)||
    (own(receipt,'currency_type')&&receipt.currency_type!=='BDT')||
    (own(receipt,'currency_amount')&&minor(receipt.currency_amount)!==order.amountMinor)||
    (own(receipt,'APIConnect')&&receipt.APIConnect!=='DONE'))throw Error('SSLCommerz validation mismatch or review required');
 // The provider response does not attest ERP customer/invoice or installation.
 // These are copied only from the stored expected order. Do not return card
 // data, raw responses, credentials or a claim of a live financial settlement.
 return {...order,evidenceStatus:'synthetic-payment-verified',settlementAllowed:false};
}

// shurjoPay verification response contract. Synthetic, no transport or settlement.
// The provider payment ID must already be stored from authenticated checkout;
// a browser return or IPN cannot select another order to verify.
// https://shurjopay.com.bd/frontend-developers/direct-integration-with-api
export async function verifyMockShurjopayOrder({scope,expected,providerOrderId,queryVerification}){
 assertMockScope(scope);
 if(scope.provider!=='SHURJOPAY_PAYBILL'||typeof queryVerification!=='function'||
    !expected||expected.tenantId!==scope.tenantId||expected.provider!==scope.provider||expected.accountRef!==scope.accountRef||
    !['customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId'].every(k=>safeId(expected[k]))||
    !safeId(providerOrderId)||providerOrderId!==expected.providerOrderId||expected.trxId==='0'||
    !validAmount(expected.amountMinor)||expected.currency!=='BDT')throw Error('Invalid synthetic shurjoPay order');
 const order=Object.freeze(Object.fromEntries(['tenantId','provider','accountRef','customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId','amountMinor','currency'].map(k=>[k,expected[k]])));
 const context=Object.freeze({tenantId:order.tenantId,provider:order.provider,accountRef:order.accountRef,environment:'sandbox',synthetic:true});
 const result=await queryVerification(context,order.providerOrderId);
 if(!Array.isArray(result)||result.length!==1||!result[0]||typeof result[0]!=='object'||Array.isArray(result[0]))throw Error('Ambiguous shurjoPay verification');
 const receipt=result[0];
 // The public sample uses four decimal places; no rounding, discounts,
 // currency conversion, partial payments or non-zero sub-poisha are admitted.
 const minor=v=>{
  const s=typeof v==='number'&&Number.isFinite(v)?String(v):v;
  if(typeof s!=='string'||!/^(?:0|[1-9][0-9]{0,7})(?:\.[0-9]{1,2}0{0,2})?$/.test(s))return NaN;
  const [whole,fraction='']=s.split('.');
  return Number(whole)*100+Number(fraction.padEnd(2,'0').slice(0,2));
 };
 const received=own(receipt,'received_amount')?minor(receipt.received_amount):minor(receipt.recived_amount);
 if((receipt.sp_code!==1000&&receipt.sp_code!=='1000')||
    receipt.order_id!==order.providerOrderId||receipt.customer_order_id!==order.orderId||
    receipt.bank_trx_id!==order.trxId||receipt.currency!=='BDT'||
    minor(receipt.amount)!==order.amountMinor||minor(receipt.payable_amount)!==order.amountMinor||received!==order.amountMinor||
    (own(receipt,'received_amount')&&own(receipt,'recived_amount')&&minor(receipt.recived_amount)!==received)||
    (own(receipt,'discount_amount')&&minor(receipt.discount_amount)!==0)||
    (own(receipt,'disc_percent')&&minor(receipt.disc_percent)!==0)||
    (own(receipt,'usd_amt')&&minor(receipt.usd_amt)!==0)||
    (own(receipt,'bank_status')&&!['Success','Successful'].includes(receipt.bank_status))||
    (own(receipt,'transaction_status')&&!['Success','Successful','Completed'].includes(receipt.transaction_status)))throw Error('shurjoPay verification mismatch or review required');
 // Store/account identity is supplied by the independently scoped mock query,
 // not attested by this public response. Never expose raw card or payer data.
 return {...order,evidenceStatus:'synthetic-payment-verified',settlementAllowed:false};
}

// Stripe direct-account test-mode contract: retrieve PaymentIntent with
// latest_charge expanded, using the exact stored account and intent.
// https://docs.stripe.com/api/payment_intents/object
// https://docs.stripe.com/api/charges/object
// The injected query must attest the independently selected account identity;
// neither a browser return nor webhook supplies financial proof. No transport here.
export async function verifyMockStripeOrder({scope,expected,queryIntent}){
 if(!scope||scope.provider!=='stripe'||scope.environment!=='sandbox'||scope.synthetic!==true||
    !safeId(scope.tenantId)||!safeId(scope.accountRef)||typeof queryIntent!=='function'||
    !expected||expected.tenantId!==scope.tenantId||expected.provider!==scope.provider||expected.accountRef!==scope.accountRef||
    !['customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId'].every(k=>safeId(expected[k]))||
    !/^acct_[A-Za-z0-9]+$/.test(expected.merchantId)||!/^pi_[A-Za-z0-9]+$/.test(expected.providerOrderId)||
    !/^ch_[A-Za-z0-9]+$/.test(expected.trxId)||!validAmount(expected.amountMinor)||expected.amountMinor>99999999||expected.currency!=='BDT')throw Error('Invalid synthetic Stripe order');
 const order=Object.freeze(Object.fromEntries(['tenantId','provider','accountRef','customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId','amountMinor','currency'].map(k=>[k,expected[k]])));
 const context=Object.freeze({tenantId:order.tenantId,provider:order.provider,accountRef:order.accountRef,environment:'sandbox',synthetic:true});
 const result=await queryIntent(context,order.merchantId,order.providerOrderId);
 const p=result?.intent,c=p?.latest_charge;
 if(result?.accountId!==order.merchantId||!p||p.object!=='payment_intent'||p.id!==order.providerOrderId||
    p.livemode!==false||p.status!=='succeeded'||p.currency!=='bdt'||p.amount!==order.amountMinor||
    p.amount_received!==order.amountMinor||p.amount_capturable!==0||p.metadata?.erp_order_id!==order.orderId||
    p.review!==null||p.transfer_data!==null||p.on_behalf_of!==null||
    !c||c.object!=='charge'||c.id!==order.trxId||c.payment_intent!==order.providerOrderId||
    c.livemode!==false||c.status!=='succeeded'||c.currency!=='bdt'||c.amount!==order.amountMinor||
    c.amount_captured!==order.amountMinor||c.amount_refunded!==0||c.paid!==true||c.captured!==true||
    c.refunded!==false||c.disputed!==false||c.review!==null||c.transfer_data!==null||c.on_behalf_of!==null)throw Error('Stripe verification mismatch or review required');
 // No raw payment object, customer data, client secret or claim of settlement.
 return {...order,evidenceStatus:'synthetic-payment-verified',settlementAllowed:false};
}

// Razorpay Orders/Payments readback contract: synthetic BDT-only scope.
// https://razorpay.com/docs/api/orders/fetch-with-id/
// https://razorpay.com/docs/api/payments/fetch-with-id/
// The caller must independently authenticate the configured merchant and check disputes.
// This fixture has no transport, provider onboarding, settlement or production authorization.
export async function verifyMockRazorpayOrder({scope,expected,queryOrderAndPayment}){
 if(!scope||scope.provider!=='razorpay'||scope.environment!=='sandbox'||scope.synthetic!==true||
    !safeId(scope.tenantId)||!safeId(scope.accountRef)||typeof queryOrderAndPayment!=='function'||
    !expected||expected.tenantId!==scope.tenantId||expected.provider!==scope.provider||expected.accountRef!==scope.accountRef||
    !['customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId'].every(k=>safeId(expected[k]))||
    expected.orderId.length>40||!/^order_[A-Za-z0-9]+$/.test(expected.providerOrderId)||
    !/^pay_[A-Za-z0-9]+$/.test(expected.trxId)||!validAmount(expected.amountMinor)||
    expected.currency!=='BDT')throw Error('Invalid synthetic Razorpay order');
 const order=Object.freeze(Object.fromEntries(['tenantId','provider','accountRef','customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId','amountMinor','currency'].map(k=>[k,expected[k]])));
 const context=Object.freeze({tenantId:order.tenantId,provider:order.provider,accountRef:order.accountRef,environment:'sandbox',synthetic:true});
 const result=await queryOrderAndPayment(context,order.merchantId,order.providerOrderId,order.trxId);
 const o=result?.order,p=result?.payment;
 // Test mode, account identity and dispute review are adapter attestations, not
 // fields supplied by the Razorpay order/payment JSON or an incoming webhook.
 if(result?.accountId!==order.merchantId||result.mode!=='test'||result.disputeCheck!=='clear'||
    !o||o.entity!=='order'||o.id!==order.providerOrderId||o.receipt!==order.orderId||
    o.status!=='paid'||o.currency!==order.currency||o.amount!==order.amountMinor||
    o.amount_paid!==order.amountMinor||o.amount_due!==0||
    !p||p.entity!=='payment'||p.id!==order.trxId||p.order_id!==order.providerOrderId||
    p.currency!==order.currency||p.amount!==order.amountMinor||p.status!=='captured'||
    p.captured!==true||p.amount_refunded!==0||p.refund_status!==null||p.error_code!==null)
    throw Error('Razorpay verification mismatch or review required');
 // No raw provider data, financial ledger write, or activation.
 return {...order,evidenceStatus:'synthetic-payment-verified',settlementAllowed:false};
}

// PayPal REST Orders v2 sandbox evidence; no settlement or network transport.
export async function verifyMockPayPalCapture({scope,expected,queryOrderAndCapture}){
  // Only a narrow two-decimal PayPal REST sandbox evidence contract; never BDT settlement.
  if(!scope||scope.provider!=='paypal'||scope.environment!=='sandbox'||scope.synthetic!==true||
    !safeId(scope.tenantId)||!safeId(scope.accountRef)||typeof queryOrderAndCapture!=='function'||
    !expected||expected.tenantId!==scope.tenantId||expected.provider!==scope.provider||expected.accountRef!==scope.accountRef||
    !['customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId'].every(k=>safeId(expected[k]))||
    !/^[A-Z0-9]{13}$/.test(expected.merchantId)||!/^[A-Z0-9]{1,20}$/.test(expected.providerOrderId)||
    !/^[A-Z0-9]{1,20}$/.test(expected.trxId)||!validAmount(expected.amountMinor)||
    !['USD','EUR','GBP'].includes(expected.currency))throw Error('Invalid synthetic PayPal capture evidence');
  const order=Object.freeze(Object.fromEntries(['tenantId','provider','accountRef','customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId','amountMinor','currency'].map(k=>[k,expected[k]])));
  const context=Object.freeze({tenantId:order.tenantId,provider:order.provider,accountRef:order.accountRef,environment:'sandbox',synthetic:true});
  const result=await queryOrderAndCapture(context,order.merchantId,order.providerOrderId,order.trxId);
  const amountMatches=a=>a?.currency_code===order.currency&&typeof a.value==='string'&&/^(?:0|[1-9][0-9]{0,7})\.[0-9]{2}$/.test(a.value)&&Number(a.value.replace('.',''))===order.amountMinor;
  const o=result?.order;
  const u=Array.isArray(o?.purchase_units)&&o.purchase_units.length===1?o.purchase_units[0]:null;
  const p=u?.payments;
  const embedded=Array.isArray(p?.captures)&&p.captures.length===1?p.captures[0]:null;
  const capture=result?.capture;
  const captureMatches=c=>c?.id===order.trxId&&c.status==='COMPLETED'&&c.final_capture===true&&
    c.status_details==null&&amountMatches(c.amount)&&c.custom_id===order.orderId&&c.invoice_id===order.invoiceId;
  // Mode, merchant identity and dispute/refund review are independent adapter attestations,
  // not claims that these are native PayPal response fields.
  if(result?.accountId!==order.merchantId||result.mode!=='sandbox'||result.disputeCheck!=='clear'||result.refundCheck!=='clear'||
    o?.id!==order.providerOrderId||o.intent!=='CAPTURE'||o.status!=='COMPLETED'||
    u?.payee?.merchant_id!==order.merchantId||u.custom_id!==order.orderId||u.invoice_id!==order.invoiceId||!amountMatches(u.amount)||
    (p.refunds!==undefined&&(!Array.isArray(p.refunds)||p.refunds.length!==0))||
    (p.authorizations!==undefined&&(!Array.isArray(p.authorizations)||p.authorizations.length!==0))||
    !captureMatches(embedded)||!captureMatches(capture)||capture.supplementary_data?.related_ids?.order_id!==order.providerOrderId||
    capture.payee?.merchant_id!==order.merchantId)throw Error('PayPal verification mismatch or review required');
  // Evidence deliberately cannot satisfy the existing BDT success receipt contract.
  return {...order,evidenceStatus:'synthetic-capture-verified',settlementAllowed:false};
}

// Provisional bKash tokenized checkout response fixture. Official merchant-version
// contract must be verified before enabling transport. https://developer.bka.sh/
export async function verifyMockBkashCheckout({scope,expected,queryStatus}){
  // Provisional tokenized checkout v2 fixture, not PayBill, not a live adapter.
  if(!scope||scope.provider!=='bkash'||scope.environment!=='sandbox'||scope.synthetic!==true||
    !safeId(scope.tenantId)||!safeId(scope.accountRef)||typeof queryStatus!=='function'||
    !expected||expected.tenantId!==scope.tenantId||expected.provider!==scope.provider||expected.accountRef!==scope.accountRef||
    !['customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId'].every(k=>safeId(expected[k]))||
    !validAmount(expected.amountMinor)||expected.currency!=='BDT')throw Error('Invalid synthetic bKash checkout evidence');
  const order=Object.freeze(Object.fromEntries(['tenantId','provider','accountRef','customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId','amountMinor','currency'].map(k=>[k,expected[k]])));
  const context=Object.freeze({tenantId:order.tenantId,provider:order.provider,accountRef:order.accountRef,environment:'sandbox',synthetic:true});
  // Independent read only. No Execute, Create, refund or callback processing.
  const result=await queryStatus(context,order.merchantId,order.providerOrderId);
  const p=result?.payment;
  const minor=v=>{
    if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,7})(?:\.[0-9]{1,2})?$/.test(v))return NaN;
    const [whole,fraction='']=v.split('.');
    return Number(whole)*100+Number(fraction.padEnd(2,'0'));
  };
  // Account identity, contract version, and refund/dispute review are
  // independently supplied fixture attestations, never claimed provider fields.
  if(result?.accountId!==order.merchantId||result.mode!=='sandbox'||result.contract!=='tokenized-v2-fixture'||
    result.refundCheck!=='clear'||result.disputeCheck!=='clear'||
    !p||typeof p!=='object'||Array.isArray(p)||
    p.paymentId!==order.providerOrderId||p.trxId!==order.trxId||p.merchantInvoiceNumber!==order.orderId||
    p.transactionStatus!=='Completed'||p.currency!=='BDT'||p.intent!=='sale'||
    minor(p.amount)!==order.amountMinor||minor(p.maxRefundableAmount)!==order.amountMinor||
    (own(p,'statusCode')&&p.statusCode!=='0000')||
    (own(p,'paymentID')&&p.paymentID!==p.paymentId)||
    (own(p,'trxID')&&p.trxID!==p.trxId)||
    (own(p,'merchantInvoice')&&p.merchantInvoice!==p.merchantInvoiceNumber))
      throw Error('bKash verification mismatch or review required');
  // No raw payer data and no status:'success': this is provisional evidence only.
  return {...order,evidenceStatus:'synthetic-checkout-verified',settlementAllowed:false};
}

// Provisional Nagad checkout status fixture: not a PayBill or live merchant adapter.
// Public examples are not an authoritative merchant-version contract.
export async function verifyMockNagadCheckout({scope,expected,queryStatus}){
  const ref=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9+/_-]{0,253}={0,2}$/.test(v);
  if(!scope||scope.provider!=='nagad'||scope.environment!=='sandbox'||scope.synthetic!==true||
    !safeId(scope.tenantId)||!safeId(scope.accountRef)||typeof queryStatus!=='function'||
    !expected||expected.tenantId!==scope.tenantId||expected.provider!==scope.provider||expected.accountRef!==scope.accountRef||
    !['customerCode','invoiceId','orderId','merchantId'].every(k=>safeId(expected[k]))||
    typeof expected.providerAttemptId!=='string'||!/^[A-Za-z0-9]{5,20}$/.test(expected.providerAttemptId)||
    !ref(expected.providerOrderId)||!ref(expected.trxId)||!validAmount(expected.amountMinor)||expected.currency!=='BDT')
      throw Error('Invalid synthetic Nagad checkout evidence');
  const order=Object.freeze(Object.fromEntries(['tenantId','provider','accountRef','customerCode','invoiceId','orderId','merchantId','trxId','providerOrderId','providerAttemptId','amountMinor','currency'].map(k=>[k,expected[k]])));
  const context=Object.freeze({tenantId:order.tenantId,provider:order.provider,accountRef:order.accountRef,environment:'sandbox',synthetic:true});
  // Query only the stored provider reference. No callback fields or checkout mutation.
  const result=await queryStatus(context,order.merchantId,order.providerOrderId);
  const p=result?.payment;
  const minor=v=>{
    if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,7})(?:\.[0-9]{1,2})?$/.test(v))return NaN;
    const [whole,fraction='']=v.split('.');
    return Number(whole)*100+Number(fraction.padEnd(2,'0'));
  };
  // The fixture envelope attests account/mode/currency/verification and review;
  // these are NOT assertions about native provider response fields.
  if(result?.accountId!==order.merchantId||result.mode!=='sandbox'||result.contract!=='nagad-checkout-fixture'||
    result.currencyCode!=='050'||result.authenticatedReadback!==true||result.refundCheck!=='clear'||result.disputeCheck!=='clear'||
    !p||typeof p!=='object'||Array.isArray(p)||p.merchantId!==order.merchantId||
    p.orderId!==order.providerAttemptId||p.paymentRefId!==order.providerOrderId||p.issuerPaymentRefNo!==order.trxId||
    p.status!=='Success'||p.statusCode!=='000'||minor(p.amount)!==order.amountMinor||
    p.cancelIssuerDateTime!==null||p.cancelIssuerRefNo!==null||
    (own(p,'currencyCode')&&p.currencyCode!=='050')||
    (own(p,'paymentReferenceId')&&p.paymentReferenceId!==p.paymentRefId)||
    (own(p,'payment_ref_id')&&p.payment_ref_id!==p.paymentRefId)||
    (own(p,'order_id')&&p.order_id!==p.orderId)||
    (own(p,'issuer_payment_ref')&&p.issuer_payment_ref!==p.issuerPaymentRefNo))
      throw Error('Nagad verification mismatch or review required');
  return {...order,evidenceStatus:'synthetic-checkout-verified',settlementAllowed:false};
}
