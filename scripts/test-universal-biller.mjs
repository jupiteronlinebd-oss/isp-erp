import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {BILLER_PROVIDERS,BANGLA_QR_PROVIDERS,MOCK_JSON_MAPPING,decodeBillerPayload,validateBillerMapping,signMockBiller,createMockBiller,verifyMockSslcommerzOrder,verifyMockShurjopayOrder,crc16Ccitt,readBanglaQr,buildBanglaQr} from '../workers/lib/universal-biller.mjs';
let passed=0;const eq=(a,b)=>{assert.deepEqual(a,b);passed++;};const rejects=async f=>{await assert.rejects(f);passed++;};const throws=f=>{assert.throws(f);passed++;};
// Fake data only; no production credentials, real provider calls or PPPoE commands.
const key=randomBytes(32),now=1800000000000;
const base={customerCode:'SYNTH-0001',invoiceId:'INV-1',orderId:'ORDER-1',merchantId:'MERCHANT-1',trxId:'TRX-1',amountMinor:60000,currency:'BDT',status:'success'};
const fixtureStore=()=>{const nonces=new Set(),transactions=new Map(),invoices=new Map(),ledger=[],outbox=[];const identity=s=>JSON.stringify([s.tenantId,s.provider,s.accountRef]);return {ledger,outbox,fetchBill(s,c){const i=invoices.get(identity(s));return c===base.customerCode?{invoiceId:base.invoiceId,outstandingMinor:i?.remaining??60000}:null;},consumeNonce(s,n){const k=identity(s)+':'+n;if(nonces.has(k))return false;nonces.add(k);return true;},settleOnce(s,r){const k=JSON.stringify([s.tenantId,s.provider,r.trxId]);const old=transactions.get(k);if(old){if(old.scope!==identity(s)||old.payload!==JSON.stringify(r))throw Error('Conflicting transaction');return {duplicate:true};}const id=identity(s),i=invoices.get(id)||{remaining:60000,suspension:'billing'};if(r.customerCode!==base.customerCode||r.invoiceId!==base.invoiceId||r.orderId!==base.orderId||r.amountMinor!==i.remaining)throw Error('Invoice mismatch');transactions.set(k,{scope:id,payload:JSON.stringify(r)});i.remaining=0;invoices.set(id,i);ledger.push({tenant:s.tenantId,amountMinor:r.amountMinor});if(i.suspension==='billing')outbox.push({tenant:s.tenantId,kind:'fixture-pppoe-enable',state:'queued-not-acked'});return {duplicate:false,paid:true};}};};
const run=async(provider)=>{const scope={tenantId:'fixture-a',provider,accountRef:'fixture-account',environment:'sandbox',synthetic:true};const store=fixtureStore();let verified={...base,tenantId:scope.tenantId,provider,accountRef:scope.accountRef};const handle=createMockBiller({scope,secret:key,merchantId:base.merchantId,store,verifyProvider:async()=>verified});let nonce=0;
 const send=async(op,body=base,override={},signScope=scope)=>{const raw=JSON.stringify(body),n='nonce-'+(++nonce),signature=await signMockBiller(signScope,key,op,now,n,raw);return handle(op,raw,{timestamp:now,nonce:n,signature,now,...override});};
 eq(await send('fetch-bill'),{invoiceId:'INV-1',outstandingMinor:60000});await rejects(()=>send('pay-bill',base,{signature:'0'.repeat(64)}));await rejects(()=>send('pay-bill',base,{now:now+300001}));await rejects(()=>send('pay-bill',base,{allowedIps:['192.0.2.1'],sourceIp:'192.0.2.2'}));await rejects(()=>send('pay-bill',base,{}, {...scope,tenantId:'fixture-b'}));await rejects(()=>send('pay-bill',{...base,merchantId:'OTHER'}));await rejects(()=>send('pay-bill',{...base,amountMinor:1}));eq(store.ledger.length,0);
 const n='replay',raw=JSON.stringify(base),signature=await signMockBiller(scope,key,'pay-bill',now,n,raw),auth={timestamp:now,nonce:n,signature,now};eq(await handle('pay-bill',raw,auth),{duplicate:false,paid:true});await rejects(()=>handle('pay-bill',raw,auth));eq(await send('pay-bill'),{duplicate:true});eq(store.ledger.length,1);eq(store.outbox.length,1);eq(store.outbox[0].state,'queued-not-acked');eq(await send('fetch-bill'),{invoiceId:'INV-1',outstandingMinor:0});verified={...verified,amountMinor:1};await rejects(()=>send('pay-bill',{...base,amountMinor:1}));eq(store.ledger.length,1);
};
for(const provider of [...BILLER_PROVIDERS,...BANGLA_QR_PROVIDERS])await run(provider);
throws(()=>createMockBiller({scope:{tenantId:'fixture-a',provider:'BKASH_PAYBILL',accountRef:'fixture',environment:'live',synthetic:true}}));
const xmlMapping={format:'xml',fields:Object.fromEntries(Object.keys(MOCK_JSON_MAPPING.fields).map(k=>[k,'bill.'+k]))};const xml='<bill>'+Object.entries(base).map(([k,v])=>`<${k}>${v}</${k}>`).join('')+'</bill>';eq({...decodeBillerPayload(xml,xmlMapping,'pay-bill')},base);throws(()=>decodeBillerPayload('<!DOCTYPE bill>'+xml,xmlMapping,'pay-bill'));throws(()=>decodeBillerPayload(xml.replace('</bill>','<trxId>other</trxId></bill>'),xmlMapping,'pay-bill'));throws(()=>validateBillerMapping({...xmlMapping,fields:{...xmlMapping.fields,trxId:'__proto__.x'}}));
eq(crc16Ccitt('123456789'),'29B1');const tlv=(t,v)=>t+String(v.length).padStart(2,'0')+v;const template=tlv('00','01')+tlv('01','11')+tlv('26',tlv('00','fixture.invalid')+tlv('01','FAKE-MID'))+tlv('52','4816')+tlv('53','050')+tlv('58','BD')+tlv('59','DEMO ISP')+tlv('60','DHAKA')+tlv('62',tlv('07','DEMO-TERM'))+'6304';const staticQr=template+crc16Ccitt(template);eq(buildBanglaQr(staticQr),staticQr);const qr=buildBanglaQr(staticQr,{amountMinor:60001,invoiceReference:'INV-1',dynamicAllowed:true});const tags=readBanglaQr(qr);eq(tags.get('01'),'12');eq(tags.get('54'),'600.01');eq(tags.get('26'),readBanglaQr(staticQr).get('26'));eq(tags.get('62'),'0105INV-10709DEMO-TERM');throws(()=>readBanglaQr(qr.slice(0,-1)+(qr.endsWith('0')?'1':'0')));throws(()=>buildBanglaQr(staticQr,{amountMinor:60001,invoiceReference:'INV-1'}));throws(()=>buildBanglaQr(staticQr,{amountMinor:-1,invoiceReference:'INV-1',dynamicAllowed:true}));throws(()=>buildBanglaQr(staticQr,{amountMinor:1,invoiceReference:'x'.repeat(26),dynamicAllowed:true}));throws(()=>buildBanglaQr(qr));

 // SSLCommerz response fixtures use the documented validation fields, not the
 // callback body. Only an independently injected mock query may supply them.
 const sslScope={tenantId:'fixture-a',provider:'SSL_COMMERZ_PAYBILL',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
 const sslOrder={...base,tenantId:sslScope.tenantId,provider:sslScope.provider,accountRef:sslScope.accountRef};
 const sslReceipt={status:'VALID',tran_id:base.orderId,val_id:'VAL-1',bank_tran_id:base.trxId,amount:'600.00',currency:'BDT',risk_level:'0',currency_type:'BDT',currency_amount:'600.00',APIConnect:'DONE',card_no:'SYNTHETIC'};
 const sslVerify=(receipt=sslReceipt,overrides={})=>verifyMockSslcommerzOrder({scope:sslScope,expected:sslOrder,validationId:'VAL-1',queryValidation:async(scope,id)=>{eq(scope,sslScope);eq(id,'VAL-1');return receipt;},...overrides});
 eq(await sslVerify(),sslOrder);
 eq(await sslVerify({...sslReceipt,status:'VALIDATED',risk_level:0}),sslOrder);
 for(const changes of [{status:'FAILED'},{status:'CANCEL'},{status:'INVALID_TRANSACTION'},{risk_level:'1'},{risk_level:undefined},{tran_id:'OTHER'},{val_id:'OTHER'},{bank_tran_id:'OTHER'},{amount:'599.99'},{amount:'6e2'},{amount:600},{amount:'600.001'},{currency:'USD'},{currency_type:'USD'},{currency_amount:'599.99'},{APIConnect:'FAILED'}])await rejects(()=>sslVerify({...sslReceipt,...changes}));
 await rejects(()=>sslVerify(sslReceipt,{scope:{...sslScope,environment:'live'}}));
 await rejects(()=>sslVerify(sslReceipt,{expected:{...sslOrder,tenantId:'fixture-b'}}));
 await rejects(()=>sslVerify(sslReceipt,{expected:{...sslOrder,accountRef:'other-account'}}));
 await rejects(()=>sslVerify(sslReceipt,{queryValidation:async()=>{throw Error('synthetic timeout');}}));
 const sslMutable={...sslOrder};const sslResult=await sslVerify(sslReceipt,{expected:sslMutable,queryValidation:async()=>{sslMutable.amountMinor=1;sslMutable.customerCode='OTHER';return sslReceipt;}});
 eq(sslResult,sslOrder);eq(Object.hasOwn(sslResult,'card_no'),false);


 // shurjoPay documented verification array and conservative synthetic success fixture.
 const spScope={tenantId:'fixture-a',provider:'SHURJOPAY_PAYBILL',accountRef:'fixture-account',environment:'sandbox',synthetic:true};
 const spOrder={...base,tenantId:spScope.tenantId,provider:spScope.provider,accountRef:spScope.accountRef,providerOrderId:'SP-1'};
 const spReceipt={sp_code:'1000',order_id:'SP-1',customer_order_id:base.orderId,bank_trx_id:base.trxId,currency:'BDT',amount:'600.0000',payable_amount:'600.0000',recived_amount:'600.0000',discount_amount:'0.0000',disc_percent:0,usd_amt:'0.0000',bank_status:'Success',transaction_status:'Completed',card_number:'SYNTHETIC'};
 const spVerify=(receipt=[spReceipt],overrides={})=>verifyMockShurjopayOrder({scope:spScope,expected:spOrder,providerOrderId:'SP-1',queryVerification:async(scope,id)=>{eq(scope,spScope);eq(id,'SP-1');return receipt;},...overrides});
 eq(await spVerify(),spOrder);
 eq(await spVerify([{...spReceipt,sp_code:1000,amount:600,payable_amount:'600',received_amount:'600.00'}]),spOrder);
 for(const changes of [{sp_code:'1001'},{sp_code:1002},{sp_code:undefined},{order_id:'OTHER'},{customer_order_id:'OTHER'},{bank_trx_id:'0'},{bank_trx_id:'OTHER'},{currency:'USD'},{amount:'599.99'},{amount:'600.0001'},{amount:'6e2'},{payable_amount:'599.00'},{recived_amount:'0.0000'},{received_amount:'599.99'},{discount_amount:'1.00'},{disc_percent:1},{usd_amt:'1.00'},{bank_status:'Cancel'},{transaction_status:'Cancelled'}])await rejects(()=>spVerify([{...spReceipt,...changes}]));
 const {recived_amount,...spCorrectSpelling}=spReceipt;
 eq(await spVerify([{...spCorrectSpelling,received_amount:'600.00'}]),spOrder);
 await rejects(()=>spVerify([spCorrectSpelling]));await rejects(()=>spVerify([]));await rejects(()=>spVerify([spReceipt,spReceipt]));await rejects(()=>spVerify(spReceipt));await rejects(()=>spVerify([null]));
 await rejects(()=>spVerify([spReceipt],{scope:{...spScope,environment:'live'}}));await rejects(()=>spVerify([spReceipt],{scope:{...spScope,synthetic:false}}));
 await rejects(()=>spVerify([spReceipt],{expected:{...spOrder,tenantId:'other'}}));await rejects(()=>spVerify([spReceipt],{expected:{...spOrder,accountRef:'other'}}));
 await rejects(()=>spVerify([spReceipt],{providerOrderId:'OTHER'}));await rejects(()=>spVerify([spReceipt],{queryVerification:async()=>{throw Error('synthetic timeout');}}));
 const spMutable={...spOrder};const spResult=await spVerify([spReceipt],{expected:spMutable,queryVerification:async()=>{spMutable.providerOrderId='OTHER';spMutable.amountMinor=1;return [spReceipt];}});
 eq(spResult,spOrder);eq(Object.hasOwn(spResult,'card_number'),false);

console.log(`PASS ${passed} mock Biller, QR and negative assertions; no provider, live ledger or real device ACK verified`);
