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
const {firstBill,billQuoteKey,billableCustomer,activationBillingDay,billingDayFromExpiry} = require("../app/lib/activation-invoice-plan.ts");
const {openingBillFor,activationReviewSettings,reactivateBill} = require("../app/lib/activation-billing-review.server.ts");
const {activationInvoiceStatements,assertActivationWrite,firstInvoiceWithActivation} = require("../app/lib/activation-invoice-writer.server.ts");
const {planPendingInactivePppoe} = require("../app/lib/client-restriction-policy.ts");
const {runScheduledMonthlyBilling,generateMonthlyInvoices} = require("../app/lib/monthly-billing.server.ts");
const {generateMonthlyBtrcDisReport}=require("../workers/lib/btrc-dis-monthly.ts");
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
  // Use the exact Edit submission normalizer and authoritative opening quote, not a duplicate policy.
  const edit=readFileSync(join(root,"app/routes/customers.$customerId.edit.tsx"),"utf8");
  const normalize=edit.match(/^  if\(!visible\("expire_date"\)[^]*?(?=^  if \(input.connected_by.length)/m)?.[0];
  assert.ok(normalize,"Locate the real Edit billing-day and expiry selection");
  const normalizeEdit=runInNewContext("(form,current,input,visible)=>{"+normalize+";return input;}",{billingDayFromExpiry});
  function quoteEdit(editSettings,stored,fields,hidden=[]){
    const values=new Map(Object.entries(fields));
    const visible=key=>!hidden.includes(key);
    const previewValue=key=>visible(key)&&values.has(key)?values.get(key):stored[key];
    const day=activationBillingDay(editSettings.useClientDay,editSettings.fixedDay,previewValue("billing_day"),previewValue("expire_date"));
    const preview=firstBill(editSettings.today,day,60000,"partial_full");
    const input=normalizeEdit(values,stored,{billing_day:String(fields.billing_day??""),expire_date:String(fields.expire_date??"")},visible);
    const saved=openingBillFor(editSettings,form(editSettings,preview),{...profile,...input},600);
    assert.equal(saved.plan.poisha,preview.poisha);
    return {day,input,saved};
  }
  const dateToDate={...settings,fixedDay:1};
  assert.equal(quoteEdit(dateToDate,{billing_day:null,expire_date:"2026-12-31"},{billing_day:"",expire_date:"2026-12-31"}).saved.plan.poisha,68000);
  assert.equal(quoteEdit(dateToDate,{billing_day:15,expire_date:"2026-12-15"},{billing_day:"",expire_date:"2026-12-30"}).input.billing_day,"30");
  assert.equal(quoteEdit(dateToDate,{billing_day:15,expire_date:"2026-12-15"},{billing_day:"15",expire_date:"2026-12-30"}).day,15);
  assert.equal(quoteEdit(dateToDate,{billing_day:15,expire_date:"2026-12-15"},{billing_day:"",expire_date:"2026-12-30"},["billing_day","expire_date"]).input.expire_date,"2026-12-15");
  assert.equal(quoteEdit(dateToDate,{billing_day:15,expire_date:"2026-12-15"},{}).input.billing_day,"15");
  assert.equal(quoteEdit(dateToDate,{billing_day:null,expire_date:"2026-12-31"},{billing_day:"",expire_date:""}).day,1);
  assert.equal(quoteEdit({...dateToDate,useClientDay:false},{billing_day:15,expire_date:"2026-12-15"},{billing_day:"",expire_date:"2026-12-30"}).day,1);
  const stale=firstBill(dateToDate.today,1,60000,"partial_full");
  assert.equal(stale.poisha,70000);
  assert.throws(()=>openingBillFor(dateToDate,form(dateToDate,stale),{...profile,billing_day:null,expire_date:"2026-12-31"},600),/changed/);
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

  // Real scheduled billing and reporting share this synthetic database.
  sql.exec(`
    ALTER TABLE customers ADD COLUMN connection_type TEXT;
    ALTER TABLE customers ADD COLUMN username TEXT;
    ALTER TABLE customers ADD COLUMN server_name TEXT;
    ALTER TABLE customers ADD COLUMN district TEXT;
    ALTER TABLE customers ADD COLUMN upazila TEXT;
    ALTER TABLE customers ADD COLUMN address TEXT;
    ALTER TABLE customers ADD COLUMN present_address TEXT;
    ALTER TABLE customers ADD COLUMN mobile_number TEXT;
    CREATE TABLE packages(id INTEGER PRIMARY KEY,speed_mbps);
    CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id,ip_address,status,updated_at);
    CREATE TABLE ip_address_allocations(id INTEGER PRIMARY KEY,customer_id,ip_address,status);
    CREATE TABLE network_pppoe_sessions(id INTEGER PRIMARY KEY,customer_id,started_at,ended_at,last_seen_at);
    CREATE TABLE btrc_dis_monthly_reports(report_month TEXT PRIMARY KEY,period_start_utc,period_end_utc,subscriber_count,session_count,source,report_json,status);
    UPDATE customers SET username='fixture-free',client_type='Free' WHERE id=5;
    UPDATE customers SET username='fixture-personal' WHERE id=6;
    INSERT INTO customers(id,status,billing_status,client_type,username,monthly_bill)
      VALUES(20,'active','free','Regular','fixture-no-session',0);
    INSERT INTO network_pppoe_sessions VALUES
      (1,5,'2026-11-10T01:00:00.000Z',NULL,'2026-11-10T02:00:00.000Z'),
      (2,6,'2026-11-10T01:00:00.000Z',NULL,'2026-11-10T02:00:00.000Z');
  `);
  assert.equal((await generateMonthlyBtrcDisReport(db,"2026-11")).subscriberCount,2);
  const report=JSON.parse(sql.prepare("SELECT report_json FROM btrc_dis_monthly_reports").get().report_json);
  assert.deepEqual(report.rows.map(row=>row.client_username),["fixture-free","fixture-personal"]);
  assert.deepEqual(report.rows.map(row=>row.selling_price_bdt_excluding_vat),[400,500],"Reported profile tariff is not an invoice or payment");
  assert.equal((await generateMonthlyBtrcDisReport(db,"2026-11")).reason,"already_exists");
  for(const id of [5,6,20])assert.equal(invoiceCount(id),0);
  console.log("PASS Free and Personal stay invoice-free, but overlapping recorded sessions appear once in monthly DIS.");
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
  // Pending/Inactive become billable only in the same reviewed Active save.
  sql.exec("UPDATE monthly_billing_settings SET enabled=1 WHERE id=1");
  for(const [id,status,billingStatus,packageId,monthly] of [[10,"active","pending",1,500],[11,"inactive","active",2,900]]){
    sql.prepare("INSERT INTO customers(id,status,billing_status,client_type,monthly_bill,billing_day,package_id,branch_id) VALUES(?,?,?,?,?,1,?,10)")
      .run(id,status,billingStatus,"regular",monthly,packageId);
    const before={status,billing_status:billingStatus,client_type:"regular",billing_day:1};
    const after={...before,status:"active",billing_status:"active"};
    const activeSettings={...settings,today:"2026-12-11"};
    const quote=firstBill(activeSettings.today,1,monthly*100,"full");
    assert.equal(openingBillFor(activeSettings,form(activeSettings,quote),before,monthly),undefined);
    assert.equal(invoiceCount(id),0);
    const opening=await reactivateBill(db,id,activeSettings,form(activeSettings,quote),after,monthly);
    assert.equal(opening.opening.plan.poisha,monthly*100);
    const mutate=()=>db.prepare("UPDATE customers SET status='active',billing_status='active' WHERE id=? AND status=? AND billing_status=?").bind(id,status,billingStatus);
    // A changed package/rate must reject the invoice AND roll back activation.
    await assert.rejects(firstInvoiceWithActivation(db,mutate(),{id,package_id:packageId,monthly_bill:monthly+1},opening.opening.plan,10,{sms:false,email:false}),/coverage/);
    assert.deepEqual({...sql.prepare("SELECT status,billing_status FROM customers WHERE id=?").get(id)},{status,billing_status:billingStatus});
    assert.equal(invoiceCount(id),0);
    await firstInvoiceWithActivation(db,mutate(),{id,package_id:packageId,monthly_bill:monthly},opening.opening.plan,10,{sms:false,email:false});
    assert.deepEqual({...sql.prepare("SELECT package_id,amount FROM invoices WHERE customer_id=?").get(id)},{package_id:packageId,amount:monthly});
    await assert.rejects(firstInvoiceWithActivation(db,mutate(),{id,package_id:packageId,monthly_bill:monthly},opening.opening.plan,10,{sms:false,email:false}),/coverage/);
    assert.equal(invoiceCount(id),1);
  }
  // The restriction policy is a dormant plan. It never authorizes a router write.
  const restricted={status:"active",billingStatus:"Pending",tenantId:"tenant-a",routerId:12,mode:"block_profile",
    packageProfile:"Home 20M",blockProfile:"Restricted",evidence:{tenantId:"tenant-a",routerId:12,profile:"Restricted",restrictionVerified:true}};
  for(const [status,billingStatus] of [["active","Pending"],["active"," INACTIVE "],["inactive","active"],["pending","active"]]){
    const x={...restricted,status,billingStatus};
    assert.deepEqual(planPendingInactivePppoe(x),{kind:"restricted",mode:"block_profile",ensureSecret:true,disabled:false,profile:"Restricted"});
    assert.deepEqual(planPendingInactivePppoe({...x,mode:"disable_secret",evidence:null}),{kind:"restricted",mode:"disable_secret",ensureSecret:true,disabled:true});
  }
  for(const status of ["active","free","personal","left"])
    assert.deepEqual(planPendingInactivePppoe({...restricted,billingStatus:status}),{kind:"inherit"});
  assert.deepEqual(planPendingInactivePppoe({...restricted,status:"left"}),{kind:"inherit"});
  assert.deepEqual(planPendingInactivePppoe({...restricted,status:"blocked"}),{kind:"inherit"});
  for(const patch of [{mode:"allow"},{mode:null},{tenantId:""},{routerId:0},{routerId:1.5},{blockProfile:""},
    {blockProfile:"Home 20M",evidence:{...restricted.evidence,profile:"Home 20M"}},{blockProfile:" Restricted "},{blockProfile:"Bad\nProfile"},{packageProfile:null},
    {evidence:null},{evidence:{...restricted.evidence,tenantId:"tenant-b"}},{evidence:{...restricted.evidence,routerId:13}},
    {evidence:{...restricted.evidence,profile:"Other"}},{evidence:{...restricted.evidence,restrictionVerified:false}}])
    assert.equal(planPendingInactivePppoe({...restricted,...patch}).kind,"hold");
  console.log("PASS: Pending/Inactive activation amount and duplicate/rollback assertions; dormant restriction plan requires verified scoped block profile.");
  console.log("PASS: month-end combined opening bill, stale/paused quote, duplicate rollback, verified reactivation and legacy guard, automatic eligibility, idempotency, historical invoice preservation");
})().finally(()=>sql.close()).catch(e=>{console.error(e);process.exitCode=1;});
