// Run actual receive and approval actions with independent staff against an isolated ledger.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {DatabaseSync} from "node:sqlite";
import vm from "node:vm";
import ts from "typescript";

const db=new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code,archived_at);
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount,status,archived_at,paid_date);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL,customer_id,amount,advance_amount REAL NOT NULL DEFAULT 0,discount_amount,payment_method,
    transaction_id UNIQUE,reference,notes,payment_status,payment_date,entry_by,received_by,entered_customer_code,payer_name,payer_phone,approved_by,approved_at);
  CREATE TABLE erp_audit_logs(actor_staff_id,action TEXT NOT NULL,module TEXT NOT NULL,entity_type,entity_id,after_json);
  CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status);
  CREATE TABLE finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by);
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name);
  INSERT INTO staff VALUES(1,'Collector'),(2,'Approver');
  INSERT INTO customers VALUES(1,'TEST',NULL);
  INSERT INTO invoices(id,customer_id,amount,status,archived_at,paid_date) VALUES(1,1,525,'unpaid',NULL,NULL);
  INSERT INTO finance_accounts VALUES(1,'cash','active');
`);
// Use the canonical matching tables and indexes, without reapplying legacy ALTERs or old triggers.
const matchingMigration=readFileSync("migrations/0029_customer_payment_matching.sql","utf8");
const matchingStart=matchingMigration.indexOf("CREATE TABLE IF NOT EXISTS payment_reference_registry (");
const matchingEnd=matchingMigration.indexOf("CREATE TABLE IF NOT EXISTS payment_reassignment_requests (");
assert.ok(matchingStart>=0&&matchingEnd>matchingStart,"Canonical matching schema must exist");
db.exec(matchingMigration.slice(matchingStart,matchingEnd));
function statement(sql,args=[]){
  const query=db.prepare(sql);
  return {bind:(...values)=>statement(sql,values),first:()=>query.get(...args),all:()=>({results:query.all(...args)}),run:()=>({meta:query.run(...args)})};
}
const env={DB:{prepare:statement,batch:async statements=>{
  db.exec("BEGIN");
  try {const rows=statements.map(s=>s.run());db.exec("COMMIT");return rows;}
  catch(error){db.exec("ROLLBACK");throw error;}
}}};
let staffId, deniedPermission, actorRole="admin";
const metadataSource=readFileSync("app/lib/payment-referenced-months.ts","utf8").replaceAll("export ","");
const normalizeReferencedMonths=vm.runInNewContext(stripTypeScriptTypes(metadataSource)+"\nnormalizeReferencedMonths");
const scopeSource=readFileSync("app/lib/customer-branch-scope.server.ts","utf8").replace("export const ","const ");
const STAFF_CUSTOMER_SCOPE_SQL=vm.runInNewContext(stripTypeScriptTypes(scopeSource)+"\nSTAFF_CUSTOMER_SCOPE_SQL");
const accounting={};
Function("exports",ts.transpileModule(readFileSync("app/lib/payment-invoice-accounting.server.ts","utf8"),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText)(accounting);
function route(path){
  const source=readFileSync(path,"utf8").replace(/^import .*;\s*$/gm,"").replaceAll("export async function","async function");
  const context=vm.createContext({Response,Request,crypto,Intl,Date,console,...accounting,
    normalizeReferencedMonths,STAFF_CUSTOMER_SCOPE_SQL,getStaffSession:()=>({role:actorRole,staffId}),isSameOrigin:()=>true,hasPermission:(_actor,permission)=>permission!==deniedPermission,getPaymentSettlementScope:()=>({allowed:true})});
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
db.exec("INSERT INTO invoices(id,customer_id,amount,status,archived_at,paid_date) VALUES(2,1,10.50,'unpaid',NULL,NULL)");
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
db.exec("INSERT INTO invoices(id,customer_id,amount,status,archived_at,paid_date) VALUES(3,1,100,'unpaid',NULL,NULL)");
const prior=await pay(30,{invoice_id:3});assert.equal(prior.success,true);
const afterPartial=counts();
assert.equal((await pay(70,{invoice_id:3,...rowContext,expected_remaining_paisa:7000})).status,400,"A partial payment does not turn remaining into original issued bill");
assert.deepEqual(counts(),afterPartial);
assert.deepEqual(split(await pay(100,{invoice_id:3,...rowContext,expected_remaining_paisa:7000})),[70,30,0],"Exact issued cash remains optional after a prior payment, while actual split is preserved");
assert.deepEqual(split(await pay(525,{...rowContext,expected_remaining_paisa:0})),[0,525,0],"Exact issued cash remains optional for a fully paid advance");
const monthTags={referenced_months:["2026-12","2026-01","2026-12"]};
const beforeAdd=counts();
assert.equal((await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0})).status,409,"New metadata is rejected safely before additive schema is available");
assert.deepEqual(counts(),beforeAdd);
db.exec(readFileSync("migrations/0162_payment_referenced_months.sql","utf8"));
assert.equal(db.prepare("SELECT COUNT(*) n FROM payments WHERE referenced_months_json IS NOT NULL").get().n,0);
assert.throws(()=>db.exec("UPDATE payments SET referenced_months_json = 'broken'"),/CHECK constraint/);
const beforeTags=counts(), nextInvoice=db.prepare("SELECT * FROM invoices WHERE id=2").get();
for(const impossible of [ ["2026-00"],["2026-13"],["1999-01"],["2101-01"],Array(13).fill("2026-01"),"2026-01"])
  assert.equal((await pay(525,{...rowContext,referenced_months:impossible})).status,400);
assert.equal((await pay(525,{...rowContext,...monthTags,linked_customer_id:undefined})).status,400);
assert.equal((await pay(525,{...rowContext,...monthTags,linked_customer_id:2})).status,409);
assert.equal((await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:1})).status,409);
assert.equal((await pay(100,{...rowContext,...monthTags,expected_remaining_paisa:0,notes:"   "})).status,400,"Month tags cannot satisfy mandatory human Remarks");
assert.deepEqual(counts(),beforeTags);
db.exec(`
 ALTER TABLE customers ADD COLUMN mikrotik_router_id;
 ALTER TABLE customers ADD COLUMN package_id;
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 INSERT INTO erp_mikrotik_routers VALUES(42,1,60,61);
 UPDATE customers SET mikrotik_router_id=42 WHERE id=1;
 INSERT INTO staff_branch_scopes VALUES(9,60,62),(8,70,61);
`);
actorRole="staff";
for(const denied of [9,8]){
 const blocked=await post(receive,denied,{linked_customer_id:1,invoice_id:1,customer_code:"TEST",amount:525,payment_method:"cash",
  ...rowContext,...monthTags,reference:"outside-collection-scope",expected_remaining_paisa:0});
 assert.equal(blocked.status,404,"Exact invoice remains unavailable to wrong Branch or POP");
 assert.deepEqual(counts(),beforeTags);
}
actorRole="admin";
db.exec(`CREATE TRIGGER fixture_reject_month_update BEFORE UPDATE OF referenced_months_json ON payments
 WHEN NEW.referenced_months_json IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture metadata update failure'); END;`);
const rolledBack=await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0,reference:"metadata-update-failed"});
assert.equal(rolledBack.status,500);
assert.deepEqual(counts(),beforeTags,"Metadata update failure rolls back the payment and leaves no reference, audit or ledger entry");
db.exec("DROP TRIGGER fixture_reject_month_update");
const tagged=await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0,reference:"tagged-once"});
assert.equal(tagged.success,true);
assert.deepEqual(split(tagged),[0,525,0]);
const stored=db.prepare("SELECT invoice_id,notes,referenced_months_json FROM payments WHERE transaction_id=?").get(tagged.receipt_id);
assert.deepEqual({...stored},{invoice_id:1,notes:null,referenced_months_json:'["2026-01","2026-12"]'});
assert.equal(counts().payments,beforeTags.payments+1);
assert.equal(counts().payment_reference_registry,beforeTags.payment_reference_registry+1);
assert.equal(counts().erp_audit_logs,beforeTags.erp_audit_logs+1);
assert.equal(counts().finance_ledger_entries,beforeTags.finance_ledger_entries);
assert.deepEqual(db.prepare("SELECT * FROM invoices WHERE id=2").get(),nextInvoice,"Another invoice is untouched");
assert.equal((await pay(525,{...rowContext,...monthTags,expected_remaining_paisa:0,reference:"tagged-once"})).status,409);
db.exec("INSERT INTO invoices(id,customer_id,amount,status,archived_at,paid_date) VALUES(4,1,525,'unpaid',NULL,NULL)");
assert.equal((await pay(300,{invoice_id:4})).success,true);
const priorId=db.prepare("SELECT MAX(id) id FROM payments WHERE invoice_id=4").get().id;
assert.equal((await decide(priorId)).success,true);
const beforeDiscountedTags=counts();
const printedBefore=cash();
const discountedTags=await pay(300,{invoice_id:4,discount_amount:25,expected_remaining_paisa:22500,
  ...rowContext,notes:"Reason for fixture discount",referenced_months:["2026-10","2026-12"]});
assert.equal(discountedTags.success,true);
assert.deepEqual(split(discountedTags),[200,100,0],"Discount and Advance still use the one authoritative invoice");
assert.equal(cash(),printedBefore,"Pending collection does not alter the independent approved cash ledger");
assert.equal(counts().payments,beforeDiscountedTags.payments+1);
const reloadTagged=db.prepare("SELECT invoice_id,payment_status,referenced_months_json FROM payments WHERE transaction_id=?").get(discountedTags.receipt_id);
assert.deepEqual({...reloadTagged},{invoice_id:4,payment_status:"pending",referenced_months_json:'["2026-10","2026-12"]'});
// Exact approved receipt loader: metadata is a read-only note after print and scope checks.
for(const column of ["name","username","phone","mobile_number","address"])db.exec("ALTER TABLE customers ADD COLUMN "+column);
db.exec(`
 ALTER TABLE invoices ADD COLUMN invoice_number;
 ALTER TABLE invoices ADD COLUMN billing_period;
 UPDATE invoices SET invoice_number='BASE-004',billing_period='2026-11' WHERE id=4;

`);
const receiptSource=readFileSync("app/routes/billing-payment-receipt.tsx","utf8").split("const money = ")[0]
 .replace(/^import .*;\s*$/gm,"").replace("export async function loader","async function loader");
const readReferencedMonths=vm.runInNewContext(stripTypeScriptTypes(metadataSource)+"\nreadReferencedMonths");
let inReceiptScope=true, canPrintReceipt=true, capabilityReads=0;
const receiptLoader=vm.runInNewContext(stripTypeScriptTypes(receiptSource)+"\nloader",{
 Request,Response,URL,readReferencedMonths,hasPermission:()=>true,getStaffSession:()=>({staffId:2}),
 requirePrint:()=>{if(!canPrintReceipt)throw new Response("Denied",{status:403});},
 getPaymentSettlementScope:()=>({allowed:inReceiptScope}),printedBrand:()=>({})
});
const receiptId=db.prepare("SELECT id FROM payments WHERE transaction_id=?").get(discountedTags.receipt_id).id;
const loadReceipt=()=>receiptLoader({request:new Request("https://fixture.invalid/receipt?payment_id="+receiptId),
 context:{cloudflare:{env:{DB:{prepare(sql){if(sql.includes("PRAGMA"))capabilityReads++;return statement(sql);}}}}}});
await assert.rejects(loadReceipt(),error=>error.status===404,"Pending tagged payment is not a receipt");
assert.equal((await decide(receiptId)).success,true);
inReceiptScope=false;
await assert.rejects(loadReceipt(),error=>error.status===403);
inReceiptScope=true;canPrintReceipt=false;
await assert.rejects(loadReceipt(),error=>error.status===403);
assert.equal(capabilityReads,0,"No metadata read before print and Branch/POP gates");
canPrintReceipt=true;
const receipt=await (await loadReceipt()).json();
assert.equal(receipt.payment.billing_period,"2026-11","Official invoice month remains authoritative");
assert.deepEqual(receipt.payment.referenced_months,["2026-10","2026-12"]);
assert.equal(receipt.payment.referenced_months_json,undefined);
console.log("PASS partial, surplus, advance on fully paid bill, approval, rejection, replay and cash ledger reconciliation.");
