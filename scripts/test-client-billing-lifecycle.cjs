/* Run with Node 22+ and the project's installed TypeScript. Uses only fabricated SQLite records. */
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {runInNewContext}=require("node:vm");
const {DatabaseSync} = require("node:sqlite");
const ts = require("typescript");
const root = join(__dirname, "..");
const before = require.extensions[".ts"];
require.extensions[".ts"] = (m,f) => m._compile(ts.transpileModule(readFileSync(f, "utf8"), {
  compilerOptions: {target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,f);
const {firstBill,billQuoteKey,billableCustomer} = require("../app/lib/activation-invoice-plan.ts");
const {openingBillFor,activationReviewSettings,reactivateBill} = require("../app/lib/activation-billing-review.server.ts");
const {activationInvoiceStatements,assertActivationWrite} = require("../app/lib/activation-invoice-writer.server.ts");
const {runScheduledMonthlyBilling,generateMonthlyInvoices} = require("../app/lib/monthly-billing.server.ts");
if(before)require.extensions[".ts"]=before;else delete require.extensions[".ts"];
const sql = new DatabaseSync(":memory:");
sql.exec(`
  PRAGMA foreign_keys=ON;
  CREATE TABLE customers(id INTEGER PRIMARY KEY, package_id INTEGER, status TEXT DEFAULT 'active', billing_status TEXT, client_type TEXT,
    monthly_bill REAL, billing_day INTEGER,billing_start_month TEXT, connection_date TEXT, archived_at TEXT, phone TEXT, email TEXT, updated_at TEXT, branch_id INTEGER);
  CREATE TABLE customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count);
  CREATE TABLE invoices(id INTEGER PRIMARY KEY, invoice_number TEXT UNIQUE, customer_id INTEGER,package_id INTEGER,amount REAL, status TEXT,
    issue_date TEXT,due_date TEXT,notes TEXT,billing_period TEXT,billing_run_id TEXT,archived_at TEXT);
  CREATE TABLE settings(key TEXT,value TEXT);
  CREATE TABLE monthly_billing_settings(id INTEGER PRIMARY KEY,enabled INTEGER,billing_day INTEGER,billing_hour INTEGER,billing_minute INTEGER,
    due_day INTEGER,notify_sms INTEGER,notify_email INTEGER,generation_mode TEXT,fixed_billing_day INTEGER,invoice_due_day INTEGER);
  INSERT INTO monthly_billing_settings VALUES(1,1,31,8,0,10,0,0,'client_billing_date',31,10);
  CREATE TABLE invoice_notification_queue(invoice_id INTEGER,channel TEXT,PRIMARY KEY(invoice_id,channel));
  CREATE TABLE invoice_generation_runs(run_id TEXT,billing_period TEXT,due_date TEXT,initiated_by INTEGER,initiated_by_name TEXT,initiated_by_email TEXT,
    source TEXT,invoice_count INTEGER,total_amount REAL,sms_requested INTEGER,email_requested INTEGER);
  INSERT INTO customers(id,status,billing_status,client_type,monthly_bill,billing_day,package_id) VALUES
    (1,'active','active','regular',600,31,1),(2,'active','Pending','corporate',400,31,1),(3,'inactive','active','regular',600,31,1),
    (4,'left','active','regular',600,31,1),(5,'active','active',' Free ',400,31,1),(6,'active','active','Personal',500,31,1),
    (7,'active',' Active ','corporate',900,31,1),(8,'active','active','regular',0,31,1),(9,'inactive','active','regular',600,31,1);
  UPDATE customers SET branch_id=10;
  UPDATE customers SET branch_id=20 WHERE id=7;
  INSERT INTO invoices(invoice_number,customer_id,amount,status,issue_date,billing_period) VALUES('legacy',9,600,'paid','2026-10-31','2026-10');
`);
const migrations = ["0165_activation_invoice_coverage.sql","2026-11-26_activation_invoice_combined.sql","2026-12-08_activation_invoice_client_type_guard.sql"];
for(let i=0;i<2;i++)for(const f of migrations)sql.exec(readFileSync(join(root, "migrations", f),"utf8"));
const statement=(q,args=[])=>({
  bind:(...vals)=>statement(q,vals),
  first:async key=>{const row=sql.prepare(q).get(...args);return row?(key?row[key]:row):null;},
  all:async()=>({results:sql.prepare(q).all(...args)}),
  run:async()=>run(q,args), q,args
});
function run(q,args){const rows=sql.prepare(q).run(...args);return {meta:{changes:rows.changes,last_row_id:rows.lastInsertRowid}};}
const db={prepare:statement, batch:async s=>{
  sql.exec("BEGIN IMMEDIATE");
  try {const result=s.map(x=>run(x.q,x.args));sql.exec("COMMIT");return result;}
  catch(e){sql.exec("ROLLBACK");throw e;}
}};
let actor={staffId:10,role:"manager",name:"Fixture",email:"fixture@example.invalid"};
const modules={
  "../lib/auth.server":{isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin,getStaffSession:async()=>actor,hasPermission:()=>true},
  "../lib/customer-branch-scope.server":{STAFF_CUSTOMER_SCOPE_SQL:"c.branch_id=?"},
  "../lib/billing-eligibility":{manualInvoicesDisabled:()=>true,MANUAL_INVOICE_MESSAGE:"Automatic only"},
};
function route(file) {
  const exports={};
  runInNewContext(ts.transpileModule(readFileSync(join(root,"app/routes",file),"utf8"),{
    fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  }).outputText,{exports,Response,Request,URL,require:name=>modules[name]??{}});
  return exports.action;
}
const invoke=(action,body)=>action({context:{cloudflare:{env:{DB:db}}},request:new Request("https://erp.example.invalid/",{
  method:"POST",headers:{Origin:"https://erp.example.invalid","Content-Type":"application/json"},body:JSON.stringify(body)
})});
const invoiceCount=id=>sql.prepare("SELECT count(*) n FROM invoices WHERE customer_id=?").get(id).n;
const form=(settings,plan)=>new Map([["first_bill_choice",plan.firstChoice],["first_bill_review",billQuoteKey(plan,settings.dueDay)]]);
(async()=>{
  const now=new Date("2026-11-26T02:00:00Z");
  const settings=await activationReviewSettings(db,now);
  assert.equal(settings.today,"2026-11-26");
  const plan=firstBill(settings.today,31,60000,"partial_full");
  assert.equal(plan.poisha,68000);assert.equal(plan.breakdown.partial.end,"2026-11-29");assert.equal(plan.end,"2026-12-30");
  const profile={status:"active",billing_status:"active",client_type:"regular",billing_day:31};
  assert.equal(openingBillFor(settings,form(settings,plan),profile,600).plan.poisha,68000);
  assert.throws(()=>openingBillFor(settings,form(settings,plan),profile,620),/changed/);
  assert.throws(()=>openingBillFor({...settings,enabled:false},form(settings,plan),profile,600),/paused/);
  assert.equal(billableCustomer("active","active",100,"Personal"),false);
  const invoice=()=>activationInvoiceStatements(db,{id:1,package_id:1,monthly_bill:600},plan,10,{sms:false,email:false},null,true,null,false);
  await db.batch(invoice());assert.equal(invoiceCount(1),1);
  await assert.rejects(db.batch(invoice()),/coverage/);assert.equal(invoiceCount(1),1);
  sql.exec("UPDATE customers SET status='inactive' WHERE id=1");
  const same=await reactivateBill(db,1,{...settings,today:"2026-12-05"},new Map(),profile,600);
  assert.equal(same.opening,undefined);assert.equal(same.prior.end_date,"2026-12-30");assert.equal(invoiceCount(1),1);
  const resumedDate="2027-01-15";const resumedPlan=firstBill(resumedDate,31,60000,"partial");
  const resumed=await reactivateBill(db,1,{...settings,today:resumedDate},form(settings,resumedPlan),profile,600);
  assert.equal(resumed.opening.plan.start,resumedDate);
  await assert.rejects(reactivateBill(db,9,settings,new Map(),profile,600),/no verified service dates/);
  await assert.rejects(db.batch([db.prepare("UPDATE customers SET status='active' WHERE id=90"),...assertActivationWrite(db)]),/CHECK/);
  await runScheduledMonthlyBilling(db,new Date("2026-11-30T02:00:00Z"));
  assert.equal(invoiceCount(7),1);assert.equal(invoiceCount(1),1);
  for(const id of [2,3,4,5,6,8])assert.equal(invoiceCount(id),0,id);
  assert.equal(sql.prepare("SELECT amount,status FROM invoices WHERE invoice_number='legacy'").get().status,"paid");
  await runScheduledMonthlyBilling(db,new Date("2026-11-30T02:00:00Z"));
  assert.equal(invoiceCount(7),1);
  sql.exec("UPDATE monthly_billing_settings SET enabled=0 WHERE id=1");
  assert.equal(await runScheduledMonthlyBilling(db,new Date("2026-12-31T02:00:00Z")),null);
  await assert.rejects(generateMonthlyInvoices(db,{source:"manual"}),/Manual invoice generation is disabled/);
  const beforeManual=sql.prepare("SELECT count(*) n FROM invoices").get().n;
  for(const file of ["api.invoices.tsx","api.billing-runs.tsx"]){
    const blocked=await invoke(route(file),{customer_id:1,amount:100,period:"2026-12",due_date:"2026-12-31"});
    assert.equal(blocked.status,403,file);assert.equal((await blocked.json()).code,"AUTOMATIC_BILLING_ONLY");
  }
  assert.equal(sql.prepare("SELECT count(*) n FROM invoices").get().n,beforeManual);
  const bulk=route("api.customers-bulk.tsx");
  for(const [ids,status] of [[[3],"active"],[[4],"active"],[[4],"inactive"],[[2,7],"inactive"]]){
    assert.equal((await invoke(bulk,{action:"set-status",ids,status})).status,409);
  }
  assert.deepEqual(sql.prepare("SELECT status FROM customers WHERE id IN (2,3,4,7) ORDER BY id").all().map(r=>r.status),["active","inactive","left","active"]);
  assert.equal(sql.prepare("SELECT count(*) n FROM customer_bulk_audit").get().n,0);
  assert.equal((await invoke(bulk,{action:"set-status",ids:[2],status:"inactive"})).status,200);
  assert.equal((await invoke(bulk,{action:"set-status",ids:[2],status:"active"})).status,200,"Pending billing still cannot issue an invoice");
  assert.equal(invoiceCount(2),0);
  assert.equal(sql.prepare("SELECT count(*) n FROM customer_bulk_audit").get().n,2);
  console.log("PASS: month-end combined opening bill, stale/paused quote, duplicate rollback, verified reactivation and legacy guard, automatic eligibility, idempotency, historical invoice preservation");
})().finally(()=>sql.close()).catch(e=>{console.error(e);process.exitCode=1;});
