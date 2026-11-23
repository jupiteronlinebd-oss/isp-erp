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
let staffId, deniedPermission;
function route(path){
  const source=readFileSync(path,"utf8").replace(/^import .*;\s*$/gm,"").replaceAll("export async function","async function");
  const context=vm.createContext({Response,Request,crypto,Intl,Date,console,
    getStaffSession:()=>({role:"admin",staffId}),isSameOrigin:()=>true,hasPermission:(_actor,permission)=>permission!==deniedPermission,getPaymentSettlementScope:()=>({allowed:true})});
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
const counts=()=>Object.fromEntries(["payments","payment_reference_registry","erp_audit_logs","finance_ledger_entries"].map(table=>[table,db.prepare("SELECT COUNT(*) n FROM "+table).get().n]));
const beforeStale=counts();
const stale=await pay(100,{expected_remaining_paisa:22500,reference:"stale-after-pending"});
assert.equal(stale.status,409,"A new pending collection invalidates the confirmed split before the API can write");
assert.match(stale.error,/Invoice balance changed/);
assert.deepEqual(counts(),beforeStale,"Stale entry must not reserve a reference or append a payment, audit or ledger row");
assert.equal((await pay(100,{expected_remaining_paisa:"0"})).status,409,"The optional snapshot is integer paisa, not a coercible string");
assert.equal((await decide(2,"reject")).success,true);assert.equal(cash(),300);
assert.deepEqual(split(await pay(300)),[225,75,0]);
assert.equal((await decide(3)).success,true);assert.equal(cash(),600);assert.equal(state(),"paid");
assert.equal((await decide(3)).status,409);assert.equal(cash(),600);
assert.deepEqual(split(await pay(12.50,{expected_remaining_paisa:0})),[0,12.50,0]);
assert.equal((await post(approve,2,{payment_id:4,decision:"approve"})).success,true);
assert.equal(cash(),612.50);
assert.equal((await pay(10,{discount_amount:1})).status,409);
assert.equal((await pay(1.999)).status,400);
assert.equal((await pay(10,{linked_customer_id:2})).status,409);
const rowContext={collection_entry_context:"web_row_receive_bill"};
const afterLegacy=counts();
for(const notes of [undefined,"","   "]){
 const result=await pay(25,{...rowContext,expected_remaining_paisa:0,reference:"row-advance-no-reason",notes});
 assert.equal(result.status,400);assert.match(result.error,/Enter a remark/);
}
assert.deepEqual(counts(),afterLegacy,"Missing advance reason does not create a payment, reference, audit or ledger row");
assert.deepEqual(split(await pay(25,{...rowContext,expected_remaining_paisa:0,notes:" Advance reason " })),[0,25,0]);
db.exec("INSERT INTO invoices VALUES(2,1,10.50,'unpaid',NULL,NULL)");
const againstSecond=(amount,extra={})=>pay(amount,{invoice_id:2,...rowContext,expected_remaining_paisa:1050,...extra});
const beforeValidation=counts();
for(const amount of [10.49,10.51])assert.equal((await againstSecond(amount,{reference:"row-short-or-surplus",notes:"  "})).status,400);
assert.equal((await againstSecond(10.499)).status,400);
const staleWithoutNote=await againstSecond(1,{expected_remaining_paisa:1,reference:"row-stale"});
assert.equal(staleWithoutNote.status,409);assert.match(staleWithoutNote.error,/Invoice balance changed/);
deniedPermission="payments.discount.apply";
assert.equal((await againstSecond(10,{discount_amount:.50})).status,403);
deniedPermission="payments.create";
assert.equal((await againstSecond(10,{notes:"Permission test"})).status,403);
deniedPermission=undefined;
assert.deepEqual(counts(),beforeValidation);
assert.equal((await againstSecond(10,{discount_amount:.50})).status,400,"Exact post-discount cash still requires a reason");
assert.deepEqual(counts(),beforeValidation);
assert.deepEqual(split(await againstSecond(10.50)),[10.50,0,0],"Exact issued cash without adjustment needs no note");
db.exec("INSERT INTO invoices VALUES(3,1,100,'unpaid',NULL,NULL)");
const prior=await pay(30,{invoice_id:3});assert.equal(prior.success,true);
const afterPartial=counts();
assert.equal((await pay(70,{invoice_id:3,...rowContext,expected_remaining_paisa:7000})).status,400,"A partial payment does not turn remaining into original issued bill");
assert.deepEqual(counts(),afterPartial);
assert.deepEqual(split(await pay(100,{invoice_id:3,...rowContext,expected_remaining_paisa:7000})),[70,30,0],"Exact issued cash remains optional after a prior payment, while actual split is preserved");
assert.deepEqual(split(await pay(525,{...rowContext,expected_remaining_paisa:0})),[0,525,0],"Exact issued cash remains optional for a fully paid advance");
console.log("PASS partial, surplus, advance on fully paid bill, approval, rejection, replay and cash ledger reconciliation.");
