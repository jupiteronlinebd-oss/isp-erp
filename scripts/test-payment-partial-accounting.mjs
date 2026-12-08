#!/usr/bin/env node
// Actual canonical engine, isolated SQLite, no provider or production access.
// --inspect reports the present behavior without treating a known gap as PASS.
// Default mode is the regression gate for the owner's persisted invoice totals.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

const modules=new Map();
function load(name){
 if(modules.has(name))return modules.get(name);
 const source=readFileSync("app/lib/"+name+".ts","utf8"),exports={};modules.set(name,exports);
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 Function("exports","require",code)(exports,specifier=>load(specifier.replace(/^\.\//,"")));
 return exports;
}
const engine=load("payment-settlement.server");
const limits={statementBytes:0,bindings:0};
function fixture(openingPaid=0,{cache=true,applied=true}={}){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`
 CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days INTEGER,mikrotik_router_id INTEGER);
 INSERT INTO packages VALUES(1,30,1);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,is_vip INTEGER,expire_date TEXT,updated_at TEXT);
 INSERT INTO customers VALUES(1,1,1,NULL,0,date('now','+6 hours'),NULL);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 INSERT INTO erp_mikrotik_routers VALUES(1,1,NULL,1);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,paid_date TEXT,archived_at TEXT${cache?",paid_amount REAL NOT NULL DEFAULT 0,due_amount REAL NOT NULL DEFAULT 0":""});
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL,customer_id INTEGER,amount REAL,advance_amount REAL DEFAULT 0,discount_amount REAL,payment_method TEXT,transaction_id TEXT UNIQUE,reference TEXT,payment_status TEXT,approved_at TEXT,approved_by INTEGER,entry_by INTEGER,received_by INTEGER,payer_phone TEXT,entered_customer_code TEXT${applied?",applied_amount REAL":""});
 CREATE TABLE payment_reference_registry(normalized_reference TEXT PRIMARY KEY,source_type TEXT,source_id TEXT);
 CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway TEXT,settlement_mode TEXT,status TEXT,amount REAL,currency TEXT,transaction_id TEXT,verification_source TEXT,verified_at TEXT,approved_at TEXT,sender_number TEXT,requested_by INTEGER,approved_by INTEGER,updated_at TEXT,rejected_by INTEGER,rejected_at TEXT,reason TEXT);
 CREATE TABLE unmatched_payments(id INTEGER PRIMARY KEY,transaction_reference TEXT,status TEXT,assigned_customer_id INTEGER,assigned_invoice_id INTEGER,updated_at TEXT);
 CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,internal_order_id TEXT,merchant_account_id INTEGER,gateway TEXT,invoice_id INTEGER,customer_id INTEGER,amount_minor INTEGER,currency TEXT,environment TEXT,provider_transaction_id TEXT,status TEXT,verified_at TEXT,updated_at TEXT);
 CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider TEXT,branch_id INTEGER,pop_id INTEGER,environment TEXT,status TEXT,activation_at_ms INTEGER,expiry_at_ms INTEGER);
 INSERT INTO payment_merchant_accounts VALUES(1,'BKASH_PAYBILL',1,NULL,'live','verified',0,NULL);
 CREATE TABLE payment_gateway_scopes(provider TEXT,branch_id INTEGER,portal TEXT,pop_id INTEGER,enabled INTEGER);
 INSERT INTO payment_gateway_scopes VALUES('BKASH_PAYBILL',1,'customer',NULL,1);
 CREATE TABLE payment_gateway_extended_scopes(merchant_account_id INTEGER,tenant_id TEXT,portal_type TEXT,pop_id INTEGER,reseller_id INTEGER,is_enabled INTEGER);
 CREATE TABLE payment_gateway_settlement_modes(gateway TEXT,settlement_mode TEXT);
 INSERT INTO payment_gateway_settlement_modes VALUES('bkash','auto');
 CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name TEXT,status TEXT);
 INSERT INTO finance_accounts VALUES(1,'bkash','active');
 CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id INTEGER,direction TEXT,amount REAL,currency TEXT,entry_type TEXT,reference_type TEXT,reference_id TEXT,description TEXT,created_by INTEGER);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT NOT NULL,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE customer_connection_control(customer_id INTEGER,version INTEGER,requested_pppoe_username TEXT,desired_state TEXT,sync_state TEXT,last_synced_state TEXT,requested_by_staff_id INTEGER);
 CREATE TABLE tariff_direct_pop_merchants(merchant_id INTEGER,pop_id INTEGER);
 CREATE TABLE tariff_merchant_owners(merchant_id INTEGER,owner TEXT);
 CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT,archived_at TEXT);
 CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status TEXT);
 CREATE TABLE invoice_tariff_settlements(payment_id INTEGER,flow TEXT);
 `);
 if(cache)sql.prepare("INSERT INTO invoices(id,customer_id,package_id,amount,status,paid_amount,due_amount) VALUES(1,1,1,525,?,?,?)").run(openingPaid?"partial":"unpaid",openingPaid,525-openingPaid);
 else sql.prepare("INSERT INTO invoices(id,customer_id,package_id,amount,status) VALUES(1,1,1,525,?)").run(openingPaid?"partial":"unpaid");
 // A carried-in payment must be backed by the recorded payment and ledger;
 // a stale or unexplained invoice cache is not evidence of received cash.
 if(openingPaid){
  sql.prepare("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id,reference,payment_status,approved_at) VALUES(1,1,?,0,'bkash','IMPORTED-RECORDED-120','IMPORTED-PROVIDER-120','completed',CURRENT_TIMESTAMP)").run(openingPaid);
  sql.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description) VALUES(1,'in',?,'BDT','customer_payment','payment','1','Documented imported payment fixture')").run(openingPaid);
 }
 let beforeBatch;
 function statement(query,bindings=[]){
  limits.statementBytes=Math.max(limits.statementBytes,Buffer.byteLength(query));limits.bindings=Math.max(limits.bindings,bindings.length);
  assert.ok(Buffer.byteLength(query)<=100000,"D1 SQL statement byte limit");assert.ok(bindings.length<=100,"D1 bound parameter limit");
  return {bind:(...args)=>statement(query,args),first:async()=>sql.prepare(query).get(...bindings)??null,
  all:async()=>({results:sql.prepare(query).all(...bindings)}),run:async()=>({meta:sql.prepare(query).run(...bindings)})};}
 const db={prepare:statement,batch:async statements=>{const hook=beforeBatch;beforeBatch=undefined;await hook?.();sql.exec("BEGIN");try{const results=[];for(const s of statements)results.push(await s.run());sql.exec("COMMIT");return results;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone"};
 let counter=0;
 async function pay(amount,overrides={}){
  const tx="PARTIAL-"+(++counter),order="ORDER-"+tx;
  sql.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor,currency,environment,provider_transaction_id,status,verified_at) VALUES(?,1,'bkash',1,1,?,'BDT','live',?,'verified',CURRENT_TIMESTAMP)").run(order,Math.round(amount*100),tx);
  const input={gateway:"bkash",invoiceId:1,customerId:1,amount,transactionId:tx,verificationSource:"provider-server-verify:fixture",verifiedByServer:true,currency:"BDT",internalOrderId:order,...overrides};
  const result=await engine.processIncomingPayment(env,input);return {result,input};
 }
 const state=()=>({invoice:{...sql.prepare("SELECT amount,status,paid_amount,due_amount,paid_date FROM invoices WHERE id=1").get()},
  received:sql.prepare("SELECT COALESCE(SUM(amount),0) amount FROM payments WHERE payment_status='completed'").get().amount,
  pending:sql.prepare("SELECT COUNT(*) count FROM payments WHERE payment_status='pending'").get().count,
  ledger:sql.prepare("SELECT COALESCE(SUM(amount),0) amount FROM finance_ledger_entries").get().amount,
  settlements:sql.prepare("SELECT COUNT(*) count FROM payment_settlements WHERE status='auto_settled'").get().count,
  expiry:sql.prepare("SELECT expire_date FROM customers WHERE id=1").get().expire_date});
 const records=()=>Object.fromEntries(["invoices","payments","payment_settlements","payment_reference_registry","finance_ledger_entries","erp_audit_logs","customers","unmatched_payments","payment_checkout_attempts"].map(table=>[table,sql.prepare("SELECT * FROM "+table).all().map(row=>({...row}))]));
 function pending(amount,{discount=0,advance=0,receipt=false,verified=false}={}){
  const key="MANUAL-"+(++counter),reference="MANUAL-PROVIDER-"+counter;
  const result=sql.prepare("INSERT INTO payments(invoice_id,customer_id,amount,advance_amount,discount_amount,payment_method,transaction_id,reference,payment_status,entry_by,received_by,payer_phone,entered_customer_code) VALUES(1,1,?,?,?,'bkash',?,?,'pending',1,1,'01700000001','SYNTHETIC-001')").run(amount,advance,discount,key,reference);
  const id=Number(result.lastInsertRowid);
  sql.prepare("INSERT INTO payment_reference_registry VALUES(?,'payment',?)").run(reference.toLowerCase(),key);
  if(receipt)sql.prepare("INSERT INTO unmatched_payments(transaction_reference,status,assigned_customer_id,assigned_invoice_id) VALUES(?,'assigned_pending',1,1)").run(reference);
  if(verified)sql.prepare("INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,gateway,settlement_mode,status,amount,transaction_id,verification_source,verified_at) VALUES(?,1,1,'bkash','auto','pending',?,?,'provider-server-verify:fixture',CURRENT_TIMESTAMP)").run(id,amount+advance,reference);
  return id;
 }
 return {sql,env,pay,state,records,pending,beforeBatch:hook=>{beforeBatch=hook;}};
}

const findings=[];
for(const amount of [120,380,400,500]){
 const f=fixture(),expiry=f.state().expiry,{result}=await f.pay(amount),actual=f.state();
 assert.equal(result.status,"auto_settled");assert.equal(result.invoice_status,"partial");
 assert.equal(actual.invoice.status,"partial");assert.equal(actual.received,amount);assert.equal(actual.ledger,amount);
 assert.equal(actual.pending,0);assert.equal(actual.settlements,1);assert.equal(actual.expiry,expiry);assert.equal(actual.invoice.paid_date,null);
 findings.push({case:"525 bill receives "+amount,actual:actual.invoice,expected:{status:"partial",paid_amount:amount,due_amount:525-amount}});f.sql.close();
}
const cumulative=fixture();let paid=0,last;
for(const amount of [120,380,25]){
 paid+=amount;last=await cumulative.pay(amount);const actual=cumulative.state(),status=paid===525?"paid":"partial";
 assert.equal(actual.received,paid);assert.equal(actual.ledger,paid);assert.equal(actual.pending,0);assert.equal(actual.invoice.status,status);
 findings.push({case:"cumulative received "+paid,actual:actual.invoice,expected:{status,paid_amount:paid,due_amount:525-paid}});
}
const complete=cumulative.state();await assert.rejects(()=>engine.processIncomingPayment(cumulative.env,last.input));assert.deepEqual(cumulative.state(),complete);cumulative.sql.close();
// Engine accounting only: this does not assert a provider accepts a 0.33
// transfer. Never round away a legitimate issued paisa balance.
const fractional=fixture();fractional.sql.exec("UPDATE invoices SET amount=133.33,due_amount=133.33 WHERE id=1");
const fractionalExpiry=fractional.state().expiry;
await fractional.pay(133);
assert.equal(fractional.state().invoice.status,"partial");assert.equal(fractional.state().invoice.paid_amount,133);assert.equal(fractional.state().invoice.due_amount,0.33);
assert.equal(fractional.state().invoice.paid_date,null);assert.equal(fractional.state().expiry,fractionalExpiry);
await fractional.pay(0.33);
assert.equal(fractional.state().invoice.status,"paid");assert.equal(fractional.state().invoice.paid_amount,133.33);assert.equal(fractional.state().invoice.due_amount,0);
assert.equal(fractional.state().received,133.33);assert.equal(fractional.state().ledger,133.33);assert.equal(fractional.state().settlements,2);fractional.sql.close();
const opening=fixture(120);await opening.pay(380);assert.equal(opening.state().received,500);assert.equal(opening.state().ledger,500);findings.push({case:"documented imported payment120 plus receipt380",actual:opening.state().invoice,expected:{status:"partial",paid_amount:500,due_amount:25}});opening.sql.close();
const overpayment=fixture();await overpayment.pay(120);const before=overpayment.state();await assert.rejects(()=>overpayment.pay(500));assert.deepEqual(overpayment.state(),before);overpayment.sql.close();
const unverified=fixture();await assert.rejects(()=>unverified.pay(120,{verifiedByServer:false}));assert.equal(unverified.state().received,0);unverified.sql.close();

const metadata=fixture(),senderNumber="8801700000001",enteredCustomerCode="Id 313 >> 313";
const receipt=await metadata.pay(120,{senderNumber,enteredCustomerCode});
const payment=metadata.sql.prepare("SELECT transaction_id,reference,payer_phone,entered_customer_code,amount,applied_amount FROM payments").get();
assert.equal(payment.transaction_id,receipt.result.payment_reference);assert.notEqual(payment.transaction_id,receipt.input.transactionId);
assert.equal(payment.reference,receipt.input.transactionId);assert.equal(payment.payer_phone,senderNumber);assert.equal(payment.entered_customer_code,enteredCustomerCode);
assert.equal(payment.applied_amount,120);assert.equal(payment.amount,120);
assert.deepEqual({...metadata.sql.prepare("SELECT normalized_reference,source_id FROM payment_reference_registry").get()},
 {normalized_reference:receipt.input.transactionId.toLowerCase(),source_id:payment.transaction_id});
assert.deepEqual({...metadata.sql.prepare("SELECT transaction_id,sender_number FROM payment_settlements").get()},
 {transaction_id:receipt.input.transactionId,sender_number:senderNumber});
metadata.sql.close();
const compatible=fixture(0,{cache:false,applied:false});await compatible.pay(380,{senderNumber,enteredCustomerCode:"NBQP312"});
assert.equal(compatible.state().invoice.paid_amount,380);assert.equal(compatible.state().invoice.due_amount,145);
assert.equal(compatible.sql.prepare("PRAGMA table_info(payments)").all().some(c=>c.name==="applied_amount"),false,"Optional mirror is not added or required");compatible.sql.close();
const deniedSchema=fixture(0,{cache:false});await assert.rejects(()=>deniedSchema.pay(120,{verifiedByServer:false}));
assert.equal(deniedSchema.sql.prepare("PRAGMA table_info(invoices)").all().some(c=>c.name==="paid_amount"),false,"Denied callbacks cannot initiate schema writes");deniedSchema.sql.close();
for(const invalid of [{senderNumber:"bad\nphone"},{enteredCustomerCode:"X".repeat(65)}]){
 const rejected=fixture();await assert.rejects(()=>rejected.pay(120,invalid));assert.equal(rejected.state().received,0);assert.equal(rejected.sql.prepare("SELECT COUNT(*) n FROM payment_reference_registry").get().n,0);rejected.sql.close();
}
const missingMetadata=fixture();missingMetadata.sql.exec("ALTER TABLE payments DROP COLUMN payer_phone");
await assert.rejects(()=>missingMetadata.pay(120,{senderNumber}));assert.equal(missingMetadata.state().received,0);
assert.equal(missingMetadata.sql.prepare("SELECT COUNT(*) n FROM payment_reference_registry").get().n,0,"Missing supplied metadata rolls back instead of dropping it");missingMetadata.sql.close();

const discounted=fixture();
discounted.sql.exec("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id,payment_status) VALUES(1,1,0,25,'bkash','DOCUMENTED-DISCOUNT','completed')");
await discounted.pay(500);assert.equal(discounted.state().invoice.paid_amount,500);assert.equal(discounted.state().invoice.due_amount,0);assert.equal(discounted.state().invoice.status,"paid");assert.equal(discounted.state().ledger,500);discounted.sql.close();
for(const change of [
 f=>f.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405"),
 f=>f.sql.exec("UPDATE invoices SET status='paid'"),
 f=>f.sql.exec("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_status) VALUES(1,2,120,0,'completed')"),
 f=>f.sql.exec("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_status) VALUES(1,1,120,0,'COMPLETED')"),
]){
 const unsafe=fixture();change(unsafe);const previous=unsafe.state();await assert.rejects(()=>unsafe.pay(380));assert.deepEqual(unsafe.state(),previous);unsafe.sql.close();
}
const admissionRace=fixture();let racedSnapshot;
admissionRace.beforeBatch(()=>{admissionRace.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405");racedSnapshot=admissionRace.records();});
await assert.rejects(()=>admissionRace.pay(380));assert.deepEqual(admissionRace.records(),racedSnapshot,"Incoming guard runs before new cash could mask the opening discrepancy");admissionRace.sql.close();

const approver={staffId:2,role:"admin",name:"Synthetic approver",email:"fixture@example.invalid",permissions:["billing.collect"]};
for(const amount of [120,380,400,500]){
 const manual=fixture(),id=manual.pending(amount),previousExpiry=manual.state().expiry;
 const approved=await engine.executeFinalSettlement(manual.env.DB,id,approver);
 assert.equal(approved.status,"manual_settled");assert.equal(manual.state().invoice.paid_amount,amount);assert.equal(manual.state().invoice.due_amount,525-amount);
 assert.equal(manual.state().invoice.status,"partial");assert.equal(manual.state().ledger,amount);assert.equal(manual.state().pending,0);assert.equal(manual.state().expiry,previousExpiry);
 assert.equal(manual.sql.prepare("SELECT applied_amount FROM payments WHERE id=?").get(id).applied_amount,amount);
 const after=manual.records();await assert.rejects(()=>engine.executeFinalSettlement(manual.env.DB,id,approver));assert.deepEqual(manual.records(),after);manual.sql.close();
}
const withAdvance=fixture(),advanceId=withAdvance.pending(500,{discount:25,advance:100});
await engine.executeFinalSettlement(withAdvance.env.DB,advanceId,approver);
assert.equal(withAdvance.state().ledger,600);assert.equal(withAdvance.state().invoice.paid_amount,500);assert.equal(withAdvance.state().invoice.due_amount,0);assert.equal(withAdvance.state().invoice.status,"paid");withAdvance.sql.close();
for(const change of [
 f=>f.sql.exec("UPDATE payments SET amount=400 WHERE payment_status='pending'"),
 f=>f.sql.exec("UPDATE payments SET payment_method='nagad' WHERE payment_status='pending'"),
 f=>f.sql.exec("UPDATE invoices SET status='cancelled'"),
 f=>f.sql.exec("UPDATE invoices SET amount=600"),
 f=>f.sql.exec("UPDATE invoices SET paid_amount=100,due_amount=425"),
 f=>f.sql.exec("UPDATE customers SET archived_at=CURRENT_TIMESTAMP"),
]){
 const concurrent=fixture(),id=concurrent.pending(120);let expected;
 concurrent.beforeBatch(()=>{change(concurrent);expected=concurrent.records();});
 await assert.rejects(()=>engine.executeFinalSettlement(concurrent.env.DB,id,approver),error=>error.status===409);
 assert.deepEqual(concurrent.records(),expected,"A stale approval rolls back settlement, cash, invoice, audit and reference effects");concurrent.sql.close();
}
const simultaneous=fixture(),simultaneousId=simultaneous.pending(120);let committed;
simultaneous.beforeBatch(async()=>{await engine.executeFinalSettlement(simultaneous.env.DB,simultaneousId,approver);committed=simultaneous.records();});
await assert.rejects(()=>engine.executeFinalSettlement(simultaneous.env.DB,simultaneousId,approver),error=>error.status===409);
assert.deepEqual(simultaneous.records(),committed,"Second same-actor approval cannot append an extra audit or ledger posting");simultaneous.sql.close();
const maker=fixture(0,{cache:false}),makerId=maker.pending(120);
await assert.rejects(()=>engine.executeFinalSettlement(maker.env.DB,makerId,{...approver,staffId:1}),error=>error.status===403);
assert.equal(maker.sql.prepare("PRAGMA table_info(invoices)").all().some(column=>column.name==="paid_amount"),false);maker.sql.close();
const noProof=fixture(),noProofId=noProof.pending(120);
await assert.rejects(()=>engine.executeFinalSettlement(noProof.env.DB,noProofId,null,true));assert.equal(noProof.state().received,0);noProof.sql.close();
const verifiedPending=fixture(),verifiedPendingId=verifiedPending.pending(120,{verified:true});
assert.equal((await engine.executeFinalSettlement(verifiedPending.env.DB,verifiedPendingId,null,true)).status,"auto_settled");
assert.equal(verifiedPending.state().invoice.paid_amount,120);assert.equal(verifiedPending.state().pending,0);verifiedPending.sql.close();
const assigned=fixture(),assignedId=assigned.pending(525,{receipt:true}),assignedExpiry=assigned.state().expiry;
await engine.executeFinalSettlement(assigned.env.DB,assignedId,approver);
assert.notEqual(assigned.state().expiry,assignedExpiry);assert.equal(assigned.sql.prepare("SELECT status FROM unmatched_payments").get().status,"resolved");assert.equal(assigned.state().invoice.due_amount,0);assigned.sql.close();
const vip=fixture(),vipId=vip.pending(525,{receipt:true});vip.sql.exec("UPDATE customers SET is_vip=1");const vipExpiry=vip.state().expiry;
await engine.executeFinalSettlement(vip.env.DB,vipId,approver);assert.equal(vip.state().expiry,vipExpiry);
assert.equal(JSON.parse(vip.sql.prepare("SELECT after_json FROM erp_audit_logs WHERE action='SKIPPED_MANUAL_BLOCK' ORDER BY rowid DESC LIMIT 1").get().after_json).reason,"Expiry renewal missing or ineligible","Receipt renewal result uses the actual expiry statement index");vip.sql.close();
const reject=fixture(),rejectId=reject.pending(120),beforeReject=reject.state().invoice;
assert.equal((await engine.rejectManualSettlement(reject.env.DB,rejectId,approver,"Synthetic rejection")).status,"rejected");assert.deepEqual(reject.state().invoice,beforeReject);assert.equal(reject.state().ledger,0);reject.sql.close();

const gaps=findings.filter(row=>Object.entries(row.expected).some(([key,value])=>row.actual[key]!==value));
console.log(JSON.stringify({source:"actual app/lib/payment-settlement.server.ts",synthetic:true,partialStatusesAndReceiptAmountsCorrect:true,autoSettledWithoutPending:true,replayAndOverpaymentRejected:true,metadataAndSchemaCompatibility:true,atomicApprovalRacesRejected:true,limits,findings,gapCount:gaps.length},null,2));
if(process.argv.includes("--inspect")){
 console.log(gaps.length?"KNOWN GAP: persisted invoice totals differ from recorded allocations.":"No persisted-total gap observed.");
}else{
 assert.equal(gaps.length,0,"Persisted paid_amount/due_amount must cumulatively match verified receipts and preserve imported paid balance");
 console.log("PASS partial invoice accounting, verified auto-settlement, metadata, cumulative balances, manual approval, concurrent edits, renewal indices, replay and overpayment guards.");
}
