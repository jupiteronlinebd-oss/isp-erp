// Run actual receive and approval actions with independent staff against an isolated ledger.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {DatabaseSync} from "node:sqlite";
import vm from "node:vm";

const db=new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code,archived_at);
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount,status,archived_at,paid_date);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL,customer_id,amount,advance_amount REAL NOT NULL DEFAULT 0,discount_amount,payment_method,
    transaction_id UNIQUE,reference,notes,payment_status,payment_date,entry_by,received_by,entered_customer_code,payer_name,payer_phone,approved_by,approved_at);
  CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
  CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status);
  CREATE TABLE finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by);
  CREATE TABLE payment_reference_registry(id INTEGER PRIMARY KEY,normalized_reference UNIQUE,source_type,source_id);
  INSERT INTO customers VALUES(1,'TEST',NULL);
  INSERT INTO invoices VALUES(1,1,525,'unpaid',NULL,NULL);
  INSERT INTO finance_accounts VALUES(1,'cash','active');
`);
function statement(sql,args=[]){
  const query=db.prepare(sql);
  return {bind:(...values)=>statement(sql,values),first:()=>query.get(...args),all:()=>({results:query.all(...args)}),run:()=>({meta:query.run(...args)})};
}
const env={DB:{prepare:statement,batch:async statements=>{
  db.exec("BEGIN");
  try {const rows=statements.map(s=>s.run());db.exec("COMMIT");return rows;}
  catch(error){db.exec("ROLLBACK");throw error;}
}}};
let staffId;
function route(path){
  const source=readFileSync(path,"utf8").replace(/^import .*;\s*$/gm,"").replaceAll("export async function","async function");
  const context=vm.createContext({Response,Request,crypto,Intl,Date,console,
    getStaffSession:()=>({role:"admin",staffId}),isSameOrigin:()=>true,hasPermission:()=>true,getPaymentSettlementScope:()=>({allowed:true})});
  return vm.runInContext(stripTypeScriptTypes(source)+"\naction",context);
}
const receive=route("app/routes/api.payments.tsx"),approve=route("app/routes/api.payment-approvals.tsx");
async function post(action,actor,payload){
  staffId=actor;
  const response=await action({request:new Request("https://fixture.invalid/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}),context:{cloudflare:{env}}});
  return {status:response.status,...await response.json()};
}
const pay=(amount,extra={})=>post(receive,1,{linked_customer_id:1,invoice_id:1,customer_code:"TEST",amount,payment_method:"cash",...extra});
const decide=(id,decision="approve")=>post(approve,2,{payment_ids:[id],decision});
const state=()=>db.prepare("SELECT status FROM invoices WHERE id=1").get().status;
const cash=()=>db.prepare("SELECT COALESCE(SUM(amount),0) total FROM finance_ledger_entries").get().total;
const split=p=>[p.applied,p.advance,p.due];
assert.deepEqual(split(await pay(300)),[300,0,225]);
assert.equal(state(),"unpaid");
assert.equal((await decide(1)).success,true);
assert.equal(state(),"partial");assert.equal(cash(),300);
assert.deepEqual(split(await pay(250.75)),[225,25.75,0]);
assert.equal(cash(),300);
assert.equal((await decide(2,"reject")).success,true);assert.equal(cash(),300);
assert.deepEqual(split(await pay(300)),[225,75,0]);
assert.equal((await decide(3)).success,true);assert.equal(cash(),600);assert.equal(state(),"paid");
assert.equal((await decide(3)).status,409);assert.equal(cash(),600);
assert.deepEqual(split(await pay(12.50)),[0,12.50,0]);
assert.equal((await post(approve,2,{payment_id:4,decision:"approve"})).success,true);
assert.equal(cash(),612.50);
assert.equal((await pay(10,{discount_amount:1})).status,409);
assert.equal((await pay(1.999)).status,400);
assert.equal((await pay(10,{linked_customer_id:2})).status,409);
const beforeRejected = db.prepare("SELECT COUNT(*) AS count FROM payments").get().count;
assert.equal((await pay(15,{expected_remaining_paisa:50,reference:"stale-advance"})).status,409);
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payments").get().count,beforeRejected);
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payment_reference_registry").get().count,0);
assert.equal(cash(),612.50);
assert.deepEqual(split(await pay(15,{expected_remaining_paisa:0,reference:"valid-advance"})),[0,15,0]);
assert.equal((await pay(15,{expected_remaining_paisa:0,reference:"valid-advance"})).status,409);
assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payments").get().count,beforeRejected+1);
assert.equal(cash(),612.50,"matching guarded advance remains pending");
console.log("PASS partial, surplus, advance on fully paid bill, approval, rejection, replay and cash ledger reconciliation.");

