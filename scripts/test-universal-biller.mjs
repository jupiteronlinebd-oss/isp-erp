import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {BILLER_PROVIDERS,BANGLA_QR_PROVIDERS,MOCK_JSON_MAPPING,decodeBillerPayload,validateBillerMapping,signMockBiller,createMockBiller,verifyMockSslcommerzOrder,verifyMockShurjopayOrder,verifyMockStripeOrder,verifyMockRazorpayOrder,verifyMockPayPalCapture,verifyMockBkashCheckout,verifyMockNagadCheckout,crc16Ccitt,readBanglaQr,buildBanglaQr} from '../workers/lib/universal-biller.mjs';
let passed=0;const eq=(a,b)=>{assert.deepEqual(a,b);passed++;};const rejects=async f=>{await assert.rejects(f);passed++;};const throws=f=>{assert.throws(f);passed++;};
// Fake data only; no production credentials, real provider calls or PPPoE commands.
const key=randomBytes(32),now=1800000000000;
const base={customerCode:'SYNTH-0001',invoiceId:'INV-1',orderId:'ORDER-1',merchantId:'MERCHANT-1',trxId:'TRX-1',amountMinor:60000,currency:'BDT',status:'success'};
const fixtureStore=()=>{const nonces=new Set(),transactions=new Map(),invoices=new Map(),ledger=[],outbox=[];const identity=s=>JSON.stringify([s.tenantId,s.provider,s.accountRef]);return {ledger,outbox,fetchBill(s,c){const i=invoices.get(identity(s));return c===base.customerCode?{invoiceId:base.invoiceId,outstandingMinor:i?.remaining??60000}:null;},consumeNonce(s,n){const k=identity(s)+':'+n;if(nonces.has(k))return false;nonces.add(k);return true;},settleOnce(s,r){const k=JSON.stringify([s.tenantId,s.provider,r.trxId]);const old=transactions.get(k);if(old){if(old.scope!==identity(s)||old.payload!==JSON.stringify(r))throw Error('Conflicting transaction');return {duplicate:true};}const id=identity(s),i=invoices.get(id)||{remaining:60000,suspension:'billing'};if(r.customerCode!==base.customerCode||r.invoiceId!==base.invoiceId||r.orderId!==base.orderId||r.amountMinor!==i.remaining)throw Error('Invoice mismatch');transactions.set(k,{scope:id,payload:JSON.stringify(r)});i.remaining=0;invoices.set(id,i);ledger.push({tenant:s.tenantId,amountMinor:r.amountMinor});if(i.suspension==='billing')outbox.push({tenant:s.tenantId,kind:'fixture-pppoe-enable',state:'queued-not-acked'});return {duplicate:false,paid:true};}};};
const run=async(provider)=>{const scope={tenantId:'fixture-a',provider,accountRef:'fixture-account',environment:'sandbox',synthetic:true};const store=fixtureStore();let verified={...base,tenantId:scope.tenantId,provider,accountRef:scope.accountRef};const handle=createMockBiller({scope,secret:key,merchantId:base.merchantId,store,verifyProvider:async()=>verified});let nonce=0;
 const send=async(op,body=base,override={},signScope=scope)=>{const raw=JSON.stringify(body),n='nonce-'+(++nonce),signature=await signMockBiller(signScope,key,op,now,n,raw);return handle(op,raw,{timestamp:now,nonce:n,signature,now,...override});};
 eq(await send('fetch-bill'),{invoiceId:'INV-1',outstandingMinor:60000});await rejects(()=>send('pay-bill',base,{signature:'0'.repeat(64)}));await rejects(()=>send('pay-bill',base,{now:now+300001}));await rejects(()=>send('pay-bill',base,{allowedIps:['192.0.2.1'],sourceIp:'192.0.2.2'}));await rejects(()=>send('pay-bill',base,{}, {...scope,tenantId:'fixture-b'}));await rejects(()=>send('pay-bill',{...base,merchantId:'OTHER'}));await rejects(()=>send('pay-bill',{...base,amountMinor:1}));eq(store.ledger.length,0);
 verified={...verified,evidenceStatus:'synthetic-payment-verified',settlementAllowed:false};await rejects(()=>send('pay-bill'));eq(store.ledger.length,0);eq(store.outbox.length,0);
 delete verified.settlementAllowed;await rejects(()=>send('pay-bill'));eq(store.ledger.length,0);delete verified.evidenceStatus;
 verified.settlementAllowed=false;await rejects(()=>send('pay-bill'));eq(store.ledger.length,0);delete verified.settlementAllowed;
 const n='replay',raw=JSON.stringify(base),signature=await signMockBiller(scope,key,'pay-bill',now,n,raw),auth={timestamp:now,nonce:n,signature,now};eq(await handle('pay-bill',raw,auth),{duplicate:false,paid:true});await rejects(()=>handle('pay-bill',raw,auth));eq(await send('pay-bill'),{duplicate:true});eq(store.ledger.length,1);eq(store.outbox.length,1);eq(store.outbox[0].state,'queued-not-acked');eq(await send('fetch-bill'),{invoiceId:'INV-1',outstandingMinor:0});verified={...verified,amountMinor:1};await rejects(()=>send('pay-bill',{...base,amountMinor:1}));eq(store.ledger.length,1);
};
for(const provider of [...BILLER_PROVIDERS,...BANGLA_QR_PROVIDERS])await run(provider);
throws(()=>createMockBiller({scope:{tenantId:'fixture-a',provider:'BKASH_PAYBILL',accountRef:'fixture',environment:'live',synthetic:true}}));
const xmlMapping={format:'xml',fields:Object.fromEntries(Object.keys(MOCK_JSON_MAPPING.fields).map(k=>[k,'bill.'+k]))};const xml='<bill>'+Object.entries(base).map(([k,v])=>`<${k}>${v}</${k}>`).join('')+'</bill>';eq({...decodeBillerPayload(xml,xmlMapping,'pay-bill')},base);throws(()=>decodeBillerPayload('<!DOCTYPE bill>'+xml,xmlMapping,'pay-bill'));throws(()=>decodeBillerPayload(xml.replace('</bill>','<trxId>other</trxId></bill>'),xmlMapping,'pay-bill'));throws(()=>validateBillerMapping({...xmlMapping,fields:{...xmlMapping.fields,trxId:'__proto__.x'}}));
eq(crc16Ccitt('123456789'),'29B1');const tlv=(t,v)=>t+String(v.length).padStart(2,'0')+v;const template=tlv('00','01')+tlv('01','11')+tlv('26',tlv('00','fixture.invalid')+tlv('01','FAKE-MID'))+tlv('52','4816')+tlv('53','050')+tlv('58','BD')+tlv('59','DEMO ISP')+tlv('60','DHAKA')+tlv('62',tlv('07','DEMO-TERM'))+'6304';const staticQr=template+crc16Ccitt(template);eq(buildBanglaQr(staticQr),staticQr);const qr=buildBanglaQr(staticQr,{amountMinor:60001,invoiceReference:'INV-1',dynamicAllowed:true});const tags=readBanglaQr(qr);eq(tags.get('01'),'12');eq(tags.get('54'),'600.01');eq(tags.get('26'),readBanglaQr(staticQr).get('26'));eq(tags.get('62'),'0105INV-10709DEMO-TERM');throws(()=>readBanglaQr(qr.slice(0,-1)+(qr.endsWith('0')?'1':'0')));throws(()=>buildBanglaQr(staticQr,{amountMinor:60001,invoiceReference:'INV-1'}));throws(()=>buildBanglaQr(staticQr,{amountMinor:-1,invoiceReference:'INV-1',dynamicAllowed:true}));throws(()=>buildBanglaQr(staticQr,{amountMinor:1,invoiceReference:'x'.repeat(26),dynamicAllowed:true}));throws(()=>buildBanglaQr(qr));

 // SSLCommerz response fixtures use the documented validation fields, not the
 // callback body. Only an independently injected mock query may supply them.
 const evidenceOnly=({status,...order})=>({...order,evidenceStatus:'synthetic-payment-verified',settlementAllowed:false});
 const sslScope={tenantId:'fixture-a',provider:'SSL_COMMERZ_PAYBILL',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
 const sslOrder={...base,tenantId:sslScope.tenantId,provider:sslScope.provider,accountRef:sslScope.accountRef};
 const sslReceipt={status:'VALID',tran_id:base.orderId,val_id:'VAL-1',bank_tran_id:base.trxId,amount:'600.00',currency:'BDT',risk_level:'0',currency_type:'BDT',currency_amount:'600.00',APIConnect:'DONE',card_no:'SYNTHETIC'};
 const sslVerify=(receipt=sslReceipt,overrides={})=>verifyMockSslcommerzOrder({scope:sslScope,expected:sslOrder,validationId:'VAL-1',queryValidation:async(scope,id)=>{eq(scope,sslScope);eq(id,'VAL-1');return receipt;},...overrides});
 eq(await sslVerify(),evidenceOnly(sslOrder));
 eq(await sslVerify({...sslReceipt,status:'VALIDATED',risk_level:0}),evidenceOnly(sslOrder));
 for(const changes of [{status:'FAILED'},{status:'CANCEL'},{status:'INVALID_TRANSACTION'},{risk_level:'1'},{risk_level:undefined},{tran_id:'OTHER'},{val_id:'OTHER'},{bank_tran_id:'OTHER'},{amount:'599.99'},{amount:'6e2'},{amount:600},{amount:'600.001'},{currency:'USD'},{currency_type:'USD'},{currency_amount:'599.99'},{APIConnect:'FAILED'}])await rejects(()=>sslVerify({...sslReceipt,...changes}));
 await rejects(()=>sslVerify(sslReceipt,{scope:{...sslScope,environment:'live'}}));
 await rejects(()=>sslVerify(sslReceipt,{expected:{...sslOrder,tenantId:'fixture-b'}}));
 await rejects(()=>sslVerify(sslReceipt,{expected:{...sslOrder,accountRef:'other-account'}}));
 await rejects(()=>sslVerify(sslReceipt,{queryValidation:async()=>{throw Error('synthetic timeout');}}));
 const sslMutable={...sslOrder};const sslResult=await sslVerify(sslReceipt,{expected:sslMutable,queryValidation:async()=>{sslMutable.amountMinor=1;sslMutable.customerCode='OTHER';return sslReceipt;}});
 eq(sslResult,evidenceOnly(sslOrder));eq(Object.hasOwn(sslResult,'status'),false);eq(Object.hasOwn(sslResult,'card_no'),false);


 // shurjoPay documented verification array and conservative synthetic success fixture.
 const spScope={tenantId:'fixture-a',provider:'SHURJOPAY_PAYBILL',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
 const spOrder={...base,tenantId:spScope.tenantId,provider:spScope.provider,accountRef:spScope.accountRef,providerOrderId:'SP-1'};
 const spReceipt={sp_code:'1000',order_id:'SP-1',customer_order_id:base.orderId,bank_trx_id:base.trxId,currency:'BDT',amount:'600.0000',payable_amount:'600.0000',recived_amount:'600.0000',discount_amount:'0.0000',disc_percent:0,usd_amt:'0.0000',bank_status:'Success',transaction_status:'Completed',card_number:'SYNTHETIC'};
 const spVerify=(receipt=[spReceipt],overrides={})=>verifyMockShurjopayOrder({scope:spScope,expected:spOrder,providerOrderId:'SP-1',queryVerification:async(scope,id)=>{eq(scope,spScope);eq(id,'SP-1');return receipt;},...overrides});
 eq(await spVerify(),evidenceOnly(spOrder));
 eq(await spVerify([{...spReceipt,sp_code:1000,amount:600,payable_amount:'600',received_amount:'600.00'}]),evidenceOnly(spOrder));
 for(const changes of [{sp_code:'1001'},{sp_code:1002},{sp_code:undefined},{order_id:'OTHER'},{customer_order_id:'OTHER'},{bank_trx_id:'0'},{bank_trx_id:'OTHER'},{currency:'USD'},{amount:'599.99'},{amount:'600.0001'},{amount:'6e2'},{payable_amount:'599.00'},{recived_amount:'0.0000'},{received_amount:'599.99'},{discount_amount:'1.00'},{disc_percent:1},{usd_amt:'1.00'},{bank_status:'Cancel'},{transaction_status:'Cancelled'}])await rejects(()=>spVerify([{...spReceipt,...changes}]));
 const {recived_amount,...spCorrectSpelling}=spReceipt;
 eq(await spVerify([{...spCorrectSpelling,received_amount:'600.00'}]),evidenceOnly(spOrder));
 await rejects(()=>spVerify([spCorrectSpelling]));await rejects(()=>spVerify([]));await rejects(()=>spVerify([spReceipt,spReceipt]));await rejects(()=>spVerify(spReceipt));await rejects(()=>spVerify([null]));
 await rejects(()=>spVerify([spReceipt],{scope:{...spScope,environment:'live'}}));await rejects(()=>spVerify([spReceipt],{scope:{...spScope,synthetic:false}}));
 await rejects(()=>spVerify([spReceipt],{expected:{...spOrder,tenantId:'other'}}));await rejects(()=>spVerify([spReceipt],{expected:{...spOrder,accountRef:'other'}}));
 await rejects(()=>spVerify([spReceipt],{providerOrderId:'OTHER'}));await rejects(()=>spVerify([spReceipt],{queryVerification:async()=>{throw Error('synthetic timeout');}}));
 const spMutable={...spOrder};const spResult=await spVerify([spReceipt],{expected:spMutable,queryVerification:async()=>{spMutable.providerOrderId='OTHER';spMutable.amountMinor=1;return [spReceipt];}});
 eq(spResult,evidenceOnly(spOrder));eq(Object.hasOwn(spResult,'status'),false);eq(Object.hasOwn(spResult,'card_number'),false);


 // Stripe direct merchant account, test mode, expanded Charge. Custom
 // erp_order_id is an ERP-generated checkout metadata contract, not a provider ID.
 const stripeScope={tenantId:'fixture-a',provider:'stripe',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
 const stripeOrder={...base,tenantId:stripeScope.tenantId,provider:stripeScope.provider,accountRef:stripeScope.accountRef,merchantId:'acct_fixture',providerOrderId:'pi_fixture',trxId:'ch_fixture'};
 const stripeCharge={object:'charge',id:'ch_fixture',payment_intent:'pi_fixture',livemode:false,status:'succeeded',currency:'bdt',amount:60000,amount_captured:60000,amount_refunded:0,paid:true,captured:true,refunded:false,disputed:false,review:null,transfer_data:null,on_behalf_of:null,billing_details:{email:'synthetic@example.invalid'}};
 const stripeIntent={object:'payment_intent',id:'pi_fixture',livemode:false,status:'succeeded',currency:'bdt',amount:60000,amount_received:60000,amount_capturable:0,metadata:{erp_order_id:base.orderId},review:null,transfer_data:null,on_behalf_of:null,latest_charge:stripeCharge,client_secret:'synthetic-not-a-key'};
 const stripeResult={accountId:'acct_fixture',intent:stripeIntent};
 const stripeVerify=(receipt=stripeResult,overrides={})=>verifyMockStripeOrder({scope:stripeScope,expected:stripeOrder,queryIntent:async(scope,account,id)=>{eq(scope,stripeScope);eq(account,'acct_fixture');eq(id,'pi_fixture');return receipt;},...overrides});
 const stripeVerified=await stripeVerify();eq(stripeVerified,evidenceOnly(stripeOrder));eq(Object.hasOwn(stripeVerified,'status'),false);eq(Object.hasOwn(stripeVerified,'client_secret'),false);eq(Object.hasOwn(stripeVerified,'billing_details'),false);
 for(const changes of [{object:'charge'},{id:'pi_other'},{livemode:true},{livemode:undefined},{status:'processing'},{status:'requires_capture'},{currency:'usd'},{amount:59999},{amount:'60000'},{amount_received:59999},{amount_capturable:1},{metadata:{erp_order_id:'OTHER'}},{metadata:null},{review:'prv_fixture'},{transfer_data:{destination:'acct_other'}},{on_behalf_of:'acct_other'},{latest_charge:'ch_fixture'},{latest_charge:null}])await rejects(()=>stripeVerify({...stripeResult,intent:{...stripeIntent,...changes}}));
 for(const changes of [{object:'payment_intent'},{id:'ch_other'},{payment_intent:'pi_other'},{livemode:true},{status:'failed'},{currency:'usd'},{amount:59999},{amount_captured:59999},{amount_refunded:1},{paid:false},{captured:false},{refunded:true},{disputed:true},{disputed:undefined},{review:'prv_fixture'},{transfer_data:{destination:'acct_other'}},{on_behalf_of:'acct_other'}])await rejects(()=>stripeVerify({...stripeResult,intent:{...stripeIntent,latest_charge:{...stripeCharge,...changes}}}));
 await rejects(()=>stripeVerify({...stripeResult,accountId:'acct_other'}));await rejects(()=>stripeVerify(null));await rejects(()=>stripeVerify(stripeResult,{scope:{...stripeScope,environment:'live'}}));await rejects(()=>stripeVerify(stripeResult,{scope:{...stripeScope,synthetic:false}}));await rejects(()=>stripeVerify(stripeResult,{expected:{...stripeOrder,tenantId:'other'}}));await rejects(()=>stripeVerify(stripeResult,{expected:{...stripeOrder,accountRef:'other'}}));await rejects(()=>stripeVerify(stripeResult,{expected:{...stripeOrder,merchantId:'wrong'}}));await rejects(()=>stripeVerify(stripeResult,{expected:{...stripeOrder,providerOrderId:'wrong'}}));await rejects(()=>stripeVerify(stripeResult,{expected:{...stripeOrder,currency:'USD'}}));await rejects(()=>stripeVerify(stripeResult,{queryIntent:async()=>{throw Error('synthetic timeout');}}));
 const mutableStripeOrder={...stripeOrder};const immutableStripeResult=await stripeVerify(stripeResult,{expected:mutableStripeOrder,queryIntent:async()=>{mutableStripeOrder.amountMinor=1;mutableStripeOrder.providerOrderId='pi_other';return stripeResult;}});eq(immutableStripeResult,evidenceOnly(stripeOrder));

async function razorpayAssertions(eq,rejects,verifyMockRazorpayOrder,base){
 const scope={tenantId:'fixture-a',provider:'razorpay',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
 const expected={...base,tenantId:scope.tenantId,provider:scope.provider,accountRef:scope.accountRef,merchantId:'acc_fixture',providerOrderId:'order_fixture',trxId:'pay_fixture'};
 const order={entity:'order',id:'order_fixture',receipt:base.orderId,status:'paid',currency:'BDT',amount:60000,amount_paid:60000,amount_due:0};
 const payment={entity:'payment',id:'pay_fixture',order_id:'order_fixture',currency:'BDT',amount:60000,status:'captured',captured:true,amount_refunded:0,refund_status:null,error_code:null,email:'synthetic@example.invalid',contact:'synthetic'};
 const fixture={accountId:'acc_fixture',mode:'test',disputeCheck:'clear',order,payment};
 const verify=(receipt=fixture,overrides={})=>verifyMockRazorpayOrder({scope,expected,queryOrderAndPayment:async(s,merchant,id,trx)=>{eq(s,scope);eq(merchant,'acc_fixture');eq(id,'order_fixture');eq(trx,'pay_fixture');return receipt;},...overrides});
 const verified=await verify();eq(verified,evidenceOnly(expected));eq(Object.hasOwn(verified,'status'),false);eq(Object.hasOwn(verified,'email'),false);eq(Object.hasOwn(verified,'contact'),false);
 for(const changes of [{entity:'payment'},{id:'order_other'},{receipt:'OTHER'},{receipt:null},{status:'attempted'},{currency:'INR'},{amount:59999},{amount:'60000'},{amount_paid:59999},{amount_due:1},{amount_due:undefined}])await rejects(()=>verify({...fixture,order:{...order,...changes}}));
 for(const changes of [{entity:'order'},{id:'pay_other'},{order_id:'order_other'},{currency:'USD'},{amount:59999},{amount:'60000'},{status:'authorized'},{status:'refunded'},{captured:false},{captured:undefined},{amount_refunded:1},{amount_refunded:undefined},{refund_status:'partial'},{refund_status:undefined},{error_code:'BAD_REQUEST_ERROR'},{error_code:undefined}])await rejects(()=>verify({...fixture,payment:{...payment,...changes}}));
 for(const changes of [{accountId:'acc_other'},{mode:'live'},{mode:undefined},{disputeCheck:'open'},{disputeCheck:'unknown'},{disputeCheck:undefined},{order:null},{payment:null}])await rejects(()=>verify({...fixture,...changes}));
 await rejects(()=>verify(null));
 let calls=0;
 const forbidden=async()=>{calls++;return fixture;};
 for(const changes of [{tenantId:'other'},{accountRef:'other'},{provider:'stripe'},{merchantId:''},{providerOrderId:'wrong'},{trxId:'wrong'},{orderId:'X'.repeat(41)},{amountMinor:0},{amountMinor:1.5},{currency:'USD'}])await rejects(()=>verify(fixture,{expected:{...expected,...changes},queryOrderAndPayment:forbidden}));
 for(const changes of [{environment:'live'},{synthetic:false},{tenantId:'other'},{accountRef:'other'},{provider:'stripe'}])await rejects(()=>verify(fixture,{scope:{...scope,...changes},queryOrderAndPayment:forbidden}));
 eq(calls,0);
 await rejects(()=>verify(fixture,{queryOrderAndPayment:async()=>{throw Error('synthetic timeout');}}));
 const mutable={...expected};
 eq(await verify(fixture,{expected:mutable,queryOrderAndPayment:async()=>{mutable.amountMinor=1;mutable.trxId='pay_other';return fixture;}}),evidenceOnly(expected));
}
await razorpayAssertions(eq,rejects,verifyMockRazorpayOrder,base);

async function paypalAssertions(eq,rejects,verifyMockPayPalCapture){
  const scope={tenantId:'fixture-a',provider:'paypal',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
  const expected={tenantId:scope.tenantId,provider:scope.provider,accountRef:scope.accountRef,customerCode:'SYNTH-1',invoiceId:'INV-1',orderId:'ORDER-1',merchantId:'FIXTUREMERCH1',providerOrderId:'ORDERFIXTURE1',trxId:'CAPTUREFIXTURE1',amountMinor:60001,currency:'USD'};
  const amount={currency_code:'USD',value:'600.01'};
  const capture={id:expected.trxId,status:'COMPLETED',final_capture:true,amount,custom_id:expected.orderId,invoice_id:expected.invoiceId,payee:{merchant_id:expected.merchantId},supplementary_data:{related_ids:{order_id:expected.providerOrderId}}};
  const unit={amount,payee:{merchant_id:expected.merchantId},custom_id:expected.orderId,invoice_id:expected.invoiceId,payments:{captures:[capture],refunds:[]}};
  const order={id:expected.providerOrderId,intent:'CAPTURE',status:'COMPLETED',purchase_units:[unit],payer:{email_address:'synthetic@example.invalid'}};
  const fixture={accountId:expected.merchantId,mode:'sandbox',disputeCheck:'clear',refundCheck:'clear',order,capture};
  const verify=(result=fixture,overrides={})=>verifyMockPayPalCapture({scope,expected,queryOrderAndCapture:async(s,merchant,id,trx)=>{eq(s,scope);eq(merchant,expected.merchantId);eq(id,expected.providerOrderId);eq(trx,expected.trxId);return result;},...overrides});
  const evidence={...expected,evidenceStatus:'synthetic-capture-verified',settlementAllowed:false};
  const verified=await verify();eq(verified,evidence);eq(Object.hasOwn(verified,'status'),false);eq(Object.hasOwn(verified,'payer'),false);
  for(const changes of [{accountId:'OTHER'},{mode:'live'},{mode:undefined},{disputeCheck:'unknown'},{refundCheck:'unknown'},{refundCheck:undefined},{capture:null},{order:null}])await rejects(()=>verify({...fixture,...changes}));
  for(const changes of [{id:'OTHER'},{intent:'AUTHORIZE'},{status:'APPROVED'},{purchase_units:[]},{purchase_units:[unit,unit]}])await rejects(()=>verify({...fixture,order:{...order,...changes}}));
  for(const changes of [{custom_id:'OTHER'},{invoice_id:'OTHER'},{payee:{merchant_id:'OTHER'}},{amount:{...amount,value:'600.00'}},{payments:{captures:[]}},{payments:{captures:[capture,capture]}},{payments:{captures:[capture],refunds:[{}]}},{payments:{captures:[capture],authorizations:[{}]}}])await rejects(()=>verify({...fixture,order:{...order,purchase_units:[{...unit,...changes}]}}));
  for(const changes of [{id:'OTHER'},{status:'PENDING'},{status:'REFUNDED'},{status:'PARTIALLY_REFUNDED'},{final_capture:false},{final_capture:undefined},{status_details:{reason:'PENDING_REVIEW'}},{custom_id:'OTHER'},{invoice_id:'OTHER'},{amount:{...amount,value:'600.010'}},{amount:{...amount,value:'6e2'}},{amount:{...amount,value:600.01}},{amount:{...amount,currency_code:'BDT'}},{amount:{...amount,value:'600.00'}},{supplementary_data:{related_ids:{order_id:'OTHER'}}},{payee:{merchant_id:'OTHER'}}])await rejects(()=>verify({...fixture,capture:{...capture,...changes}}));
  await rejects(()=>verify({...fixture,order:{...order,purchase_units:[{...unit,payments:{captures:[{...capture,status:'PENDING'}]}}]}}));
  let calls=0;const forbidden=async()=>{calls++;return fixture;};
  for(const changes of [{currency:'BDT'},{currency:'JPY'},{amountMinor:0},{amountMinor:1.5},{tenantId:'other'},{provider:'stripe'},{accountRef:'other'},{merchantId:'wrong'},{providerOrderId:'wrong'},{trxId:'wrong'}])await rejects(()=>verify(fixture,{expected:{...expected,...changes},queryOrderAndCapture:forbidden}));
  for(const changes of [{environment:'live'},{synthetic:false},{tenantId:'other'},{accountRef:'other'},{provider:'stripe'}])await rejects(()=>verify(fixture,{scope:{...scope,...changes},queryOrderAndCapture:forbidden}));
  eq(calls,0);
  await rejects(()=>verify(fixture,{queryOrderAndCapture:async()=>{throw Error('fixture timeout');}}));
  const mutable={...expected};eq(await verify(fixture,{expected:mutable,queryOrderAndCapture:async()=>{mutable.currency='BDT';mutable.amountMinor=1;return fixture;}}),evidence);
}
await paypalAssertions(eq,rejects,verifyMockPayPalCapture);

async function bkashAssertions(eq,rejects,verifyMockBkashCheckout){
  const scope={tenantId:'fixture-a',provider:'bkash',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
  const expected={tenantId:scope.tenantId,provider:scope.provider,accountRef:scope.accountRef,customerCode:'SYNTH-1',invoiceId:'INV-1',orderId:'ORDER-1',merchantId:'MERCHANT-1',providerOrderId:'PAYMENT-1',trxId:'TRX-1',amountMinor:60001,currency:'BDT'};
  const payment={paymentId:expected.providerOrderId,trxId:expected.trxId,merchantInvoiceNumber:expected.orderId,transactionStatus:'Completed',currency:'BDT',intent:'sale',amount:'600.01',maxRefundableAmount:'600.01',payerAccount:'synthetic-not-real'};
  const fixture={accountId:expected.merchantId,mode:'sandbox',contract:'tokenized-v2-fixture',refundCheck:'clear',disputeCheck:'clear',payment};
  const verify=(result=fixture,overrides={})=>verifyMockBkashCheckout({scope,expected,queryStatus:async(s,merchant,id)=>{eq(s,scope);eq(merchant,expected.merchantId);eq(id,expected.providerOrderId);eq(Object.isFrozen(s),true);return result;},...overrides});
  const evidence={...expected,evidenceStatus:'synthetic-checkout-verified',settlementAllowed:false};
  const verified=await verify();eq(verified,evidence);eq(Object.hasOwn(verified,'status'),false);eq(Object.hasOwn(verified,'payerAccount'),false);
  for(const changes of [{accountId:'OTHER'},{mode:'live'},{contract:'legacy'},{contract:undefined},{refundCheck:'unknown'},{refundCheck:undefined},{disputeCheck:'open'},{disputeCheck:undefined},{payment:null},{payment:[]}])await rejects(()=>verify({...fixture,...changes}));
  for(const changes of [{paymentId:'OTHER'},{paymentId:undefined},{trxId:'OTHER'},{merchantInvoiceNumber:'OTHER'},{transactionStatus:'Initiated'},{transactionStatus:'Authorized'},{transactionStatus:'Refunded'},{currency:'USD'},{intent:'authorization'},{amount:'600.00'},{amount:'600.010'},{amount:'6e2'},{amount:600.01},{amount:'0600.01'},{maxRefundableAmount:'600.00'},{maxRefundableAmount:undefined},{statusCode:'2003'},{statusCode:0},{paymentID:'OTHER'},{trxID:'OTHER'},{merchantInvoice:'OTHER'}])await rejects(()=>verify({...fixture,payment:{...payment,...changes}}));
  eq(await verify({...fixture,payment:{...payment,statusCode:'0000',paymentID:payment.paymentId,trxID:payment.trxId,merchantInvoice:payment.merchantInvoiceNumber}}),evidence);
  let calls=0;const forbidden=async()=>{calls++;return fixture;};
  for(const changes of [{tenantId:'other'},{accountRef:'other'},{provider:'BKASH_PAYBILL'},{merchantId:''},{orderId:''},{trxId:''},{providerOrderId:''},{currency:'USD'},{amountMinor:0},{amountMinor:1.5}])await rejects(()=>verify(fixture,{expected:{...expected,...changes},queryStatus:forbidden}));
  for(const changes of [{environment:'live'},{synthetic:false},{tenantId:'other'},{accountRef:'other'},{provider:'BKASH_PAYBILL'}])await rejects(()=>verify(fixture,{scope:{...scope,...changes},queryStatus:forbidden}));
  eq(calls,0);
  await rejects(()=>verify(fixture,{queryStatus:async()=>{throw Error('fixture timeout');}}));
  const mutable={...expected};eq(await verify(fixture,{expected:mutable,queryStatus:async()=>{mutable.amountMinor=1;mutable.providerOrderId='OTHER';return fixture;}}),evidence);
}
await bkashAssertions(eq,rejects,verifyMockBkashCheckout);


async function nagadAssertions(eq,rejects,verifyMockNagadCheckout){
 const scope={tenantId:'fixture-a',provider:'nagad',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
 const expected={tenantId:scope.tenantId,provider:scope.provider,accountRef:scope.accountRef,customerCode:'SYNTH-1',invoiceId:'INV-1',orderId:'ERP-ORDER-1',merchantId:'MERCHANT-1',providerAttemptId:'Attempt123',providerOrderId:'RefAB+/Z==',trxId:'Issuer123=',amountMinor:60001,currency:'BDT'};
 const payment={merchantId:expected.merchantId,orderId:expected.providerAttemptId,paymentRefId:expected.providerOrderId,issuerPaymentRefNo:expected.trxId,status:'Success',statusCode:'000',amount:'600.01',cancelIssuerDateTime:null,cancelIssuerRefNo:null,clientMobileNo:'synthetic-not-real'};
 const fixture={accountId:expected.merchantId,mode:'sandbox',contract:'nagad-checkout-fixture',currencyCode:'050',authenticatedReadback:true,refundCheck:'clear',disputeCheck:'clear',payment};
 const verify=(result=fixture,overrides={})=>verifyMockNagadCheckout({scope,expected,queryStatus:async(s,merchant,id)=>{eq(s,scope);eq(merchant,expected.merchantId);eq(id,expected.providerOrderId);eq(Object.isFrozen(s),true);return result;},...overrides});
 const evidence={...expected,evidenceStatus:'synthetic-checkout-verified',settlementAllowed:false};
 const verified=await verify();eq(verified,evidence);eq(Object.hasOwn(verified,'status'),false);eq(Object.hasOwn(verified,'clientMobileNo'),false);
 for(const changes of [{accountId:'OTHER'},{mode:'live'},{contract:undefined},{currencyCode:'840'},{currencyCode:undefined},{authenticatedReadback:false},{authenticatedReadback:undefined},{refundCheck:'unknown'},{refundCheck:undefined},{disputeCheck:'open'},{disputeCheck:undefined},{payment:null},{payment:[]}])await rejects(()=>verify({...fixture,...changes}));
 for(const changes of [{merchantId:'OTHER'},{orderId:expected.orderId},{paymentRefId:'OTHER'},{issuerPaymentRefNo:'OTHER'},{status:'Pending'},{status:'PartialCancelled'},{status:'Cancelled'},{status:'Fraud'},{status:'success'},{statusCode:'999'},{statusCode:0},{amount:'600.00'},{amount:'600.010'},{amount:'6e2'},{amount:600.01},{amount:'0600.01'},{cancelIssuerDateTime:undefined},{cancelIssuerDateTime:'cancelled'},{cancelIssuerRefNo:'cancelled'},{cancelIssuerRefNo:undefined},{currencyCode:'840'},{paymentReferenceId:'OTHER'},{payment_ref_id:'OTHER'},{order_id:'OTHER'},{issuer_payment_ref:'OTHER'}])await rejects(()=>verify({...fixture,payment:{...payment,...changes}}));
 eq(await verify({...fixture,payment:{...payment,currencyCode:'050',paymentReferenceId:payment.paymentRefId,payment_ref_id:payment.paymentRefId,order_id:payment.orderId,issuer_payment_ref:payment.issuerPaymentRefNo}}),evidence);
 let calls=0;const forbidden=async()=>{calls++;return fixture;};
 for(const changes of [{tenantId:'other'},{accountRef:'other'},{provider:'NAGAD_PAYBILL'},{merchantId:''},{orderId:''},{providerAttemptId:'1234'},{providerAttemptId:'Attempt-1'},{providerAttemptId:'X'.repeat(21)},{providerOrderId:''},{providerOrderId:'x?query'},{providerOrderId:'x'.repeat(257)},{trxId:'a b'},{trxId:''},{currency:'USD'},{amountMinor:0},{amountMinor:1.5}])await rejects(()=>verify(fixture,{expected:{...expected,...changes},queryStatus:forbidden}));
 for(const changes of [{environment:'live'},{synthetic:false},{tenantId:'other'},{accountRef:'other'},{provider:'NAGAD_PAYBILL'}])await rejects(()=>verify(fixture,{scope:{...scope,...changes},queryStatus:forbidden}));
 eq(calls,0);
 await rejects(()=>verify(fixture,{queryStatus:async()=>{throw Error('fixture timeout');}}));
 const mutable={...expected};eq(await verify(fixture,{expected:mutable,queryStatus:async()=>{mutable.amountMinor=1;mutable.providerAttemptId='Other123';mutable.providerOrderId='OTHER';return fixture;}}),evidence);
}
await nagadAssertions(eq,rejects,verifyMockNagadCheckout);

console.log(`PASS ${passed} mock Biller, QR and negative assertions; no provider, live ledger or real device ACK verified`);
