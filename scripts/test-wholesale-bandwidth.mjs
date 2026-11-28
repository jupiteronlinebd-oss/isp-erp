import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import vm from "node:vm";
const ts=createRequire(import.meta.url)("typescript");
function load(path, bindings={}) {
  const exports={};
  const source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true,fileName:path});
  assert.equal(code.diagnostics.length,0,path);
  vm.runInNewContext(code.outputText,{exports,crypto,URL,Request,Response,FormData,require:specifier=>bindings[specifier]});
  return exports;
}
const vat=load("app/lib/billing-vat.ts"), statuses=load("app/lib/billing-status.ts");
const lib=load("app/lib/wholesale-bandwidth.server.ts",{"./billing-vat":vat,"./billing-status":statuses});
assert.equal(statuses.RECURRING_MONTHLY_CHARGE_SQL,
  "round(coalesce(c.monthly_bill, 0), 2) > 0 AND lower(trim(coalesce(c.billing_status, ''))) = 'active'");
const run=lib.runWholesaleMonthlyBilling,report=(db,month,cid=1,access=true)=>lib.readWholesaleReport(db,month,cid,"",[],access);
const create=(db,inputs={})=>lib.createWholesaleAgreement(db,{customer_id:1,buyer_kind:"corporate",category:"IIG",purchaseId:10,
  first_month:"2025-02",last_month:"2025-03",due_day:31,mbps_milli:25000,rate_paisa:30000,...inputs},9,"",[]);
function fixture() {
 const sql=new DatabaseSync(":memory:");
 sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,status TEXT,billing_status TEXT,monthly_bill REAL,archived_at TEXT,client_code TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number TEXT UNIQUE,customer_id INTEGER,amount REAL,status TEXT,issue_date TEXT,due_date TEXT,notes TEXT,billing_period TEXT,archived_at TEXT, UNIQUE(customer_id,billing_period));
 CREATE TABLE activation_invoice_coverage(customer_id INTEGER,start_date TEXT,end_date TEXT);
 CREATE TABLE btrc_upstream_records(id INTEGER PRIMARY KEY,operator_type TEXT,operator_name TEXT,bw_distribution_point TEXT,report_month TEXT,
   bandwidth_allocation REAL,activation_date TEXT,from_date TEXT,to_date TEXT,unit_price REAL,buying_price REAL,price_mode TEXT,vat_mode TEXT,vat_percent REAL,
   base_amount_paisa INTEGER,vat_amount_paisa INTEGER,total_amount_paisa INTEGER);
 INSERT INTO btrc_upstream_records VALUES(10,'IIG','Provider','POP','2025-02',100,'2025-01-01','2025-02-01','2025-02-28',200,20000,'auto','excluded',10,2000000,200000,2200000);
 INSERT INTO btrc_upstream_records VALUES(20,'GGC','Provider','POP','2025-02',100,'2025-01-01','2025-02-01','2025-02-28',50,5000,'auto','disabled',0,500000,0,500000);
 INSERT INTO customers(id,name,status,billing_status,monthly_bill,archived_at) VALUES(1,'Corporate','active','active',0,NULL),(2,'Sub ISP','active','active',0,NULL),(3,'Retail','active','active',100,NULL),(4,'Inactive','inactive','active',0,NULL),(5,'Existing','active','active',0,NULL);
 INSERT INTO invoices VALUES(1,'OLD',5,500,'paid','2025-02-03','2025-02-20','seed',NULL,NULL);
 `);
 const migration=readFileSync(new URL("../migrations/2026-11-28_wholesale_bandwidth.sql",import.meta.url),"utf8");
 sql.exec(migration);sql.exec(migration);
 const db={prepare(text){return wrap(text,[])},batch:async list=>{
   sql.exec("BEGIN");try{const results=list.map(stmt=>stmt.execute());sql.exec("COMMIT");return results;}
   catch(e){sql.exec("ROLLBACK");throw e;}
 }};
 function wrap(query,args){return {
   bind(...values){return wrap(query,values)},
   async all(){return {success:true,results:sql.prepare(query).all(...args)}},
   async first(){return sql.prepare(query).get(...args)??null},
   execute(){return {success:true,meta:{changes:sql.prepare(query).run(...args).changes}}},
   async run(){return this.execute()}
 }}
 return {db,sql};
}
const {db,sql}=fixture(), {db:other}=fixture();
assert.equal(lib.scaledDecimal("4.125",3,10000),4125);
assert.equal(lib.scaledDecimal("4e2",3,10000),null);
assert.equal(await create(db),true);
assert.equal(await create(db,{category:"GGC",purchaseId:20,mbps_milli:10000,rate_paisa:10000}),true);
assert.equal(await create(db),false);
assert.equal(await create(db,{customer_id:3}),false);
assert.equal(await create(db,{customer_id:4}),false);
assert.equal(await create(db,{customer_id:5}),true,"historical periods can coexist with a future term but cannot be billed twice");
assert.equal((await report(other,"2025-02")).revenue,0,"different bound tenant DB");
const before=await report(db,"2025-02");
assert.equal(before.projected,true);
assert.equal(before.revenue,850000);
assert.equal(before.cost,600000);
assert.equal(before.margin,250000);
assert.equal((await report(db,"2025-02",1,false)).margin,null,"VAT-view permission");
assert.equal((await report(db,"2025-03")).margin,null,"no verified March purchases, no invented rate");
sql.exec("UPDATE btrc_upstream_records SET to_date='2025-03-01' WHERE id=10");
assert.equal((await report(db,"2025-02")).margin,null,"no assuming a multi-month purchase is a one-month cost");
sql.exec("UPDATE btrc_upstream_records SET to_date='2025-02-28', total_amount_paisa=2200001 WHERE id=10");
assert.equal((await report(db,"2025-02")).margin,null,"reject manipulated VAT totals");
sql.exec("UPDATE btrc_upstream_records SET total_amount_paisa=2200000 WHERE id=10");
assert.equal((await run(db,"2025-02-27")).created,0);
const sameDay=await Promise.all([run(db,"2025-02-28"),run(db,"2025-02-28")]);
assert.equal(sameDay.reduce((n,r)=>n+r.created,0),1);
assert.equal(sql.prepare("SELECT COUNT(*) n FROM wholesale_bandwidth_invoice_runs").get().n,1);
assert.equal(sql.prepare("SELECT due_date FROM invoices WHERE customer_id=1").get().due_date,"2025-02-28");
assert.equal(sql.prepare("SELECT amount FROM invoices WHERE id=1").get().amount,500);
assert.equal((await report(db,"2025-02")).projected,false);
assert.equal(await lib.stopWholesaleAgreement(db,1,"2025-02",9," AND c.id=?", [2]),false,"customer scope on stops");
assert.equal(await lib.stopWholesaleAgreement(db,1,"2025-02",9,"",[]),true);
assert.equal((await report(db,"2025-02")).cost,600000,"keep issued invoice cost after cancellation of future months");
assert.equal((await report(db,"2025-03")).revenue,100000);
sql.exec("INSERT INTO btrc_upstream_records SELECT 11,operator_type,operator_name,bw_distribution_point,report_month,bandwidth_allocation,activation_date,from_date,to_date,unit_price,buying_price,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa FROM btrc_upstream_records WHERE id=10");
assert.equal((await report(db,"2025-02")).cost,null,"ambiguous purchase rows never guess");
sql.exec("DELETE FROM btrc_upstream_records WHERE id=11");
assert.equal(await create(db,{customer_id:2,buyer_kind:"sub_isp",mbps_milli:100000,due_day:28}),true);
assert.equal((await report(db,"2025-02")).cost,null,"oversubscribed upstream capacity never guesses");
sql.exec("UPDATE invoices SET status='cancelled' WHERE customer_id=1");
assert.equal((await report(db,"2025-02")).revenue,0);
const rolledBack=await fixture();
await create(rolledBack.db);
rolledBack.sql.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON wholesale_bandwidth_invoice_runs BEGIN SELECT RAISE(ABORT,'test'); END;");
await assert.rejects(run(rolledBack.db,"2025-02-28"));
assert.equal(rolledBack.sql.prepare("SELECT COUNT(*) n FROM invoices WHERE customer_id=1").get().n,0,"audit failure rolls back invoice");
let actor={staffId:1,role:"staff",permissions:["billing.view","btrc.upstream.view"]};
const route=load("app/routes/billing-wholesale.tsx",{
 "react/jsx-runtime":{},"react-router":{},
 "../lib/auth.server":{getStaffSession:async()=>actor,hasPermission:(s,p)=>s.permissions.includes(p),
   isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin},
 "../lib/customer-branch-scope.server":{STAFF_CUSTOMER_SCOPE_SQL:"c.id=?"},
 "../lib/hrm-attendance-reconcile.server":{readHrmTimeZone:async()=>"Asia/Dhaka"},
 "../lib/hrm-punch-state":{hrmWorkDate:()=>"2025-02-10"},
 "../lib/wholesale-bandwidth.server":lib
});
const routeFixture=fixture();
const routeArgs=request=>({request,context:{cloudflare:{env:{DB:routeFixture.db}}}});
const inputQuery="https://test.invalid/modules/bandwidth-sale?customer=1&month=2025-02";
assert.equal((await route.loader(routeArgs(new Request(inputQuery)))).canManage,false);
await assert.rejects(route.loader(routeArgs(new Request(inputQuery.replace("customer=1","customer=2")))),r=>r.status===404);
actor.permissions=["billing.view"];
await assert.rejects(route.loader(routeArgs(new Request(inputQuery))),r=>r.status===403);
actor.permissions.push("btrc.upstream.view","billing.create_invoice","btrc.upstream.manage","billing.vat.view");
const agreement=new URLSearchParams({intent:"approve",customer:"1",pool:"10",category:"IIG",buyer_kind:"corporate",
 first_month:"2025-02",last_month:"2025-03",due_day:"31",mbps:"25",rate:"300",confirm:"yes",tenant:"untrusted"});
const post=(origin,data=agreement)=>new Request(inputQuery,{method:"POST",body:data,headers:{Origin:origin}});
await assert.rejects(route.action(routeArgs(post("https://external.invalid"))),r=>r.status===403);
const outOfScope=new URLSearchParams(agreement);outOfScope.set("customer","2");
assert.equal((await route.action(routeArgs(post("https://test.invalid",outOfScope)))).ok,false);
assert.equal((await route.action(routeArgs(post("https://test.invalid")))).ok,true);
assert.equal((await route.loader(routeArgs(new Request(inputQuery)))).report.cost,550000);
console.log("PASS: tenant-bound wholesale agreements, canonical invoicing, dates, atomic audit, no duplicate or history overwrite, verified and missing upstream-cost cases");

// Wholesale is billed by its agreement at zero retail price, not exempt from
// the same explicit Active Billing Status required by ordinary billing.
const gated=fixture();
const setBilling=gated.sql.prepare("UPDATE customers SET billing_status=? WHERE id=1");
for(const status of ["free","personal","inactive","left",null,"", "unknown"]){
 setBilling.run(status);
 assert.equal(await create(gated.db),false,"cannot approve new terms when billing status is "+String(status));
}
setBilling.run(" AcTiVe ");
assert.equal(await create(gated.db),true);
assert.equal((await run(gated.db,"2025-02-28")).created,1);
const oldInvoices=gated.sql.prepare("SELECT * FROM invoices ORDER BY id").all();
const oldRuns=gated.sql.prepare("SELECT * FROM wholesale_bandwidth_invoice_runs").all();
const oldTerms=gated.sql.prepare("SELECT * FROM wholesale_bandwidth_agreements").all();
for(const status of ["free","personal","inactive","left",null]){
 setBilling.run(status);
 const blocked=await run(gated.db,"2025-03-31");
 assert.equal(blocked.created,0,"cannot issue a new invoice when billing status is "+String(status));
 assert.equal(blocked.skipped,0,"ineligible customers never enter the candidate batch");
 assert.deepEqual(gated.sql.prepare("SELECT * FROM invoices ORDER BY id").all(),oldInvoices);
 assert.deepEqual(gated.sql.prepare("SELECT * FROM wholesale_bandwidth_invoice_runs").all(),oldRuns);
 assert.deepEqual(gated.sql.prepare("SELECT * FROM wholesale_bandwidth_agreements").all(),oldTerms);
 assert.equal((await report(gated.db,"2025-02")).invoiceId,oldRuns[0].invoice_id);
}
setBilling.run("active");
const realBatch=gated.db.batch.bind(gated.db);
gated.db.batch=list=>{
 setBilling.run("free"); // The customer changed after selection, before the first INSERT.
 return realBatch(list);
};
const raced=await run(gated.db,"2025-03-31");
assert.equal(raced.created,0);
assert.equal(raced.skipped,1);
assert.deepEqual(gated.sql.prepare("SELECT * FROM invoices ORDER BY id").all(),oldInvoices);
assert.deepEqual(gated.sql.prepare("SELECT * FROM wholesale_bandwidth_invoice_runs").all(),oldRuns);
console.log("PASS: both Active only, bad status excluded before issuing and at write time, existing invoices and terms preserved");
