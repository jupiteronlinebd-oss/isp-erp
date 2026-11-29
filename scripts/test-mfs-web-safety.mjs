import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {defaultMfsSenders,matchesMfsSender,normalizeMfsSenderList,officialMfsSender,parseMfsReceipt,parseNativeMfsReceipt} from "../app/lib/mfs-personal-parser.mjs";
import {changeMerchantLifecycle} from "../app/lib/payment-merchant-lifecycle.server.ts";

assert.deepEqual(defaultMfsSenders("bkash_merchant_sms"),["bkash","16247"]);
for(const [provider,ids] of Object.entries({
 bkash_personal:["bKash","16247"],nagad_personal:["NaGaD","16167"],
 nagad_merchant_sms:["NAGAD","16167"],rocket_personal:["16216","RoCkEt","DBBL"],upay_personal:["UPAY","16268"]
}))for(const id of ids)assert.equal(officialMfsSender(provider,id),true);
assert.equal(officialMfsSender("rocket_personal","bkash"),false);
assert.equal(matchesMfsSender(["CustomShort","bkash"],"customshort"),true);
for(const x of ["prefixBKASH","bKash1","BKASH:","bKash*","01712345678","+8801712345678","ＢＫＡＳＨ"])assert.equal(matchesMfsSender(["bkash",x],x),x==="prefixBKASH"||x==="bKash1"?true:false);
assert.equal(matchesMfsSender(["bkash"],"prefixBKASH"),false);
assert.equal(matchesMfsSender(["bkash"],"bKash1"),false);
assert.equal(matchesMfsSender([],"bkash"),false);
assert.equal(normalizeMfsSenderList(["CUSTOM","custom"]),null);
assert.deepEqual(normalizeMfsSenderList(["CUSTOM","16247"]),["custom","16247"]);
const receipt={trx_id:"ABCD123",amount_minor:52500,sender_mobile:"01700001234",reference:"TEST-12",invalid_reference:false};
assert.deepEqual(parseNativeMfsReceipt(receipt),{trxId:"ABCD123",amountMinor:52500,senderMobile:"01700001234",reference:"TEST-12",invalidReference:false});
for(const bad of [{...receipt,otp:"12345"},{...receipt,raw_message:"test"},{...receipt,amount_minor:1.25},{...receipt,sender_mobile:"+8801700001234"},{...receipt,trx_id:"xyz"},{...receipt,invalid_reference:true}])assert.equal(parseNativeMfsReceipt(bad),null);
assert.equal(parseMfsReceipt("OTP 1234. Received Tk 525 TrxID ABCD123"),null);
assert.equal(parseMfsReceipt("Received Tk 525 TrxID ABCD123").amountMinor,52500);

const db=new DatabaseSync(":memory:");
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE branches(id INTEGER PRIMARY KEY); INSERT INTO branches VALUES(1),(2);
CREATE TABLE pops(id INTEGER PRIMARY KEY);
CREATE TABLE customers(id INTEGER PRIMARY KEY); INSERT INTO customers VALUES(1);
CREATE TABLE invoices(id INTEGER PRIMARY KEY); INSERT INTO invoices VALUES(1);
CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY);
CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER); INSERT INTO staff VALUES(1,'super_admin',1),(2,'admin',1),(3,'admin',1),(4,'admin',0);
CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER);
CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER); INSERT INTO staff_branch_scopes VALUES(2,1,NULL),(4,1,NULL);
CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
CREATE TABLE unmatched_payments(id INTEGER PRIMARY KEY,notes TEXT,status TEXT);`);
for(const f of ["0139_payment_merchant_accounts.sql","0140_payment_checkout_attempts.sql","2026-11-29-payment-portal-reseller-scopes.sql"])db.exec(readFileSync(new URL("../migrations/"+f,import.meta.url),"utf8"));
const adapter={prepare(sql){return {bind(...args){return {sql,args}}}},async batch(statements){db.exec("BEGIN");try{const rows=statements.map(({sql,args})=>({meta:db.prepare(sql).run(...args)}));db.exec("COMMIT");return rows}catch(e){db.exec("ROLLBACK");throw e}}};
function merchant(status="draft",environment="sandbox",branch=1){
 const id=Number(db.prepare("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,environment,merchant_id,encrypted_credentials,encryption_iv,status) VALUES('bkash','Fabricated',?,?,'[encrypted]','example','example',?)").run(branch,environment,status).lastInsertRowid);
 return {id,provider:"bkash",branch_id:branch,pop_id:null,environment,status};
}
const attempt=(id,status)=>db.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,environment,status) VALUES(?,?,'bkash',1,1,100,'sandbox',?)").run("fake-"+id,id,status);
const status=id=>db.prepare("SELECT status FROM payment_merchant_accounts WHERE id=?").get(id)?.status;
const audit=id=>db.prepare("SELECT action,before_json,after_json FROM erp_audit_logs WHERE entity_id=?").all(String(id));
let row=merchant();
assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",2,row),"deleted");assert.equal(status(row.id),undefined);assert.equal(audit(row.id)[0].action,"payments.merchant.deleted");assert.doesNotMatch(JSON.stringify(audit(row.id)),/example|encrypted/);
row=merchant();attempt(row.id,"settled");
assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",1,row),"archived");assert.equal(status(row.id),"disabled");assert.equal(audit(row.id).length,1);assert.equal(db.prepare("SELECT count(*) n FROM payment_checkout_attempts WHERE merchant_account_id=?").get(row.id).n,1);
for(const activity of ["draft","initiated","pending","verified","review"]){
 row=merchant();attempt(row.id,activity);assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",1,row),"blocked");assert.equal(status(row.id),"draft");assert.deepEqual(audit(row.id),[]);
}
row=merchant("verified","live");assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",1,row),"blocked");assert.equal(status(row.id),"verified");
row=merchant("verified");assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",1,row),"archived");
for(const [actor,branch] of [[2,2],[3,1],[4,1]]){row=merchant("draft","sandbox",branch);assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",actor,row),"blocked");assert.equal(status(row.id),"draft");}
for(const activity of ["unmatched","assigned_pending","resolved","voided"]){
 row=merchant();db.prepare("INSERT INTO unmatched_payments(notes,status) VALUES(?,?)").run(JSON.stringify({merchant_account_id:row.id}),activity);
 const pending=activity==="unmatched"||activity==="assigned_pending";
 assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",1,row),pending?"blocked":"archived");
 assert.equal(status(row.id),pending?"draft":"disabled");
}
row=merchant();db.prepare("INSERT INTO payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type) VALUES(?,?,'customer_portal')").run(row.id,"other-tenant");assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",1,row),"blocked");
row=merchant();db.prepare("INSERT INTO payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type) VALUES(?,?,'customer_portal')").run(row.id,"tenant-mock");assert.equal(await changeMerchantLifecycle(adapter,"tenant-mock",1,row),"archived");
row=merchant();db.exec("CREATE TRIGGER test_audit_failure BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");await assert.rejects(changeMerchantLifecycle(adapter,"tenant-mock",1,row),/audit unavailable/);assert.equal(status(row.id),"draft");
console.log("MFS exact sender and native evidence rules; atomic merchant lifecycle PASS");
