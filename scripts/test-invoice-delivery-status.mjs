import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";
const load=(file,deps={})=>{
  const exports={};
  const source=readFileSync(file,"utf8");
  const result=ts.transpileModule(source,{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal(result.diagnostics.length,0);
  vm.runInNewContext(result.outputText,{exports,URL,Intl,Response,AbortSignal,fetch:deps.fetch??(()=>{throw Error('Unexpected real network');}),require:key=>deps[key]});
  return exports;
};
const delivery=load("app/lib/invoice-delivery.ts");
const {invoiceDeliveryView:view, monthlyInvoicePortalUrl:url}=delivery;
const result=(kind,record,enabled=true,contact=true,configured=true)=>JSON.parse(JSON.stringify(view(kind,record&&JSON.stringify(record),enabled,contact,configured)));
assert.deepEqual(result("email",null,false),{label:"Not queued",reason:"Automatic sending is currently off"});
assert.equal(result("email",null,true,false).reason,"Customer email is missing or invalid");
assert.equal(result("sms",null,true,true,false).reason,"Messaging provider is not configured");
assert.equal(result("sms",null,true).reason,"No dispatch was recorded for this invoice");
assert.deepEqual(result("sms",{status:"sent"}),{label:"Accepted by provider"});
assert.equal(result("sms",{status:"queued"}).label,"Queued");
assert.equal(result("email",{status:"failed",reason:"Email provider HTTP 403: private=abc"}).reason,"Provider rejected authentication or permissions");
assert.equal(result("sms",{status:"failed",reason:"HTTP 429"}).reason,"Provider rate limit reached");
assert.equal(result("sms",{status:"failed",reason:"request to provider timed out"}).reason,"Connection failed or provider outcome could not be verified");
assert.equal(result("email",{status:"not_configured",reason:"Email provider not configured (private config)"}).label,"Not configured");
assert.doesNotMatch(JSON.stringify(result("sms",{status:"failed",reason:"SECRET private.customer@example.com"})),/SECRET|private.customer/);
assert.equal(url(),"https://erp.jupiterbd.net/client/login");
assert.equal(url("https://app.example.com/admin"),"https://app.example.com/client/login");
for(const bad of ["http://app.example.com","https://user:secret@app.example.com","javascript:alert(1)"])assert.equal(url(bad),"https://erp.jupiterbd.net/client/login");
const seen=[];
const email=load("app/lib/email.ts",{"./invoice-delivery":delivery,fetch:async(endpoint,opts)=>{
  assert.equal(opts.redirect,"error");
  assert.ok(opts.signal instanceof AbortSignal);
  seen.push([endpoint,JSON.parse(opts.body)]);
  return {ok:false,status:403,text(){throw Error("Provider body must not be read");}};
}});
const fixture={to:"billing@example.invalid",customerName:"Fixture & Co",invoiceNumber:"DEMO-001",amount:525,dueDate:"2026-12-12"};
assert.equal((await email.sendMonthlyBillingEmail({},fixture)).success,false);
assert.equal(seen.length,0);
assert.equal((await email.sendMonthlyBillingEmail({RESEND_API_KEY:"synthetic",INVOICE_FROM_EMAIL:"sender@example.invalid"},fixture)).error,"Email provider HTTP 403");
assert.equal(seen.length,1);
assert.match(seen[0][1].html,/https:\/\/erp\.jupiterbd\.net\/client\/login/);
assert.match(seen[0][1].text,/https:\/\/erp\.jupiterbd\.net\/client\/login/);
assert.match(seen[0][1].text,/Due date: 2026-12-12/);
await email.sendMonthlyBillingEmail({RESEND_API_KEY:"synthetic",INVOICE_FROM_EMAIL:"sender@example.invalid"},{...fixture,status:"paid",period:"2026-11",paidMinor:50000,discountMinor:2500});
const paidMail=seen[1][1];
assert.match(paidMail.subject,/paid invoice/i);
for(const part of [paidMail.html,paidMail.text]){
 assert.match(part,/Status: Paid/);
 assert.match(part,/No payment required\./);
 assert.match(part,/Bill month: 2026-11/);
 assert.match(part,/Discount: BDT 25\.00/);
 assert.match(part,/Balance due: BDT 0\.00/);
 assert.match(part,/https:\/\/erp\.jupiterbd\.net\/client\/login/);
 assert.doesNotMatch(part,/Due date|2026-12-12|payment options/i);
}
const worker=readFileSync("workers/app.ts","utf8");
assert.match(worker,/const portalUrl=monthlyInvoicePortalUrl\(/);
const dispatchStart=worker.indexOf("async function dispatchInvoiceNotificationQueue(");
const dispatchEnd=worker.indexOf("\n}\n",dispatchStart)+2;
assert.ok(dispatchStart>=0&&dispatchEnd>dispatchStart);
const compiledDispatch=ts.transpileModule(worker.slice(dispatchStart,dispatchEnd),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText;

const {DatabaseSync}=await import("node:sqlite");
const noticeLedger=new DatabaseSync(":memory:");
noticeLedger.exec(`
 CREATE TABLE customers(id,name,phone,mobile_number,email,archived_at);
 CREATE TABLE invoices(id,customer_id,invoice_number,status,amount,due_date,billing_period,issue_date,archived_at);
 CREATE TABLE payments(invoice_id,customer_id,amount,discount_amount,payment_status,advance_amount);
 CREATE TABLE invoice_notification_queue(id,invoice_id,channel,status,attempts,next_attempt_at,updated_at,last_error);
 CREATE TABLE invoice_notifications(invoice_id,channel,recipient,status,detail);
 INSERT INTO customers(id,name,phone,mobile_number,email) VALUES(1,'Test','01000000000',NULL,'billing@example.invalid'),(2,'Other','01000000002',NULL,'other@example.invalid');
 INSERT INTO invoices(id,customer_id,invoice_number,status,amount,due_date,billing_period,issue_date) VALUES(101,1,'DEMO-A','paid',525,'2026-12-12','2026-11','2026-10-31'),
   (102,1,'DEMO-B','partial',525,'2026-12-12',NULL,'2026-11-01'),
   (103,1,'DEMO-C','unpaid',525,'2026-12-12','2026-11','2026-11-01'),
   (104,1,'DEMO-D','paid',800,'2027-01-12','2026-12','2026-12-01');
 INSERT INTO payments VALUES(101,1,500,25,'completed',75),
   (102,1,200,25,'Completed',100),
   (102,1,300,30,'pending',0),(102,1,500,90,'reversed',0),
   (102,2,200,50,'completed',0),(104,1,800,0,'completed',0);
 INSERT INTO invoice_notification_queue(id,invoice_id,channel,status,attempts,next_attempt_at,updated_at) VALUES
   (1,101,'sms','queued',0,NULL,NULL),(2,102,'sms','queued',0,NULL,NULL),
   (3,103,'sms','queued',0,NULL,NULL),(4,101,'email','queued',0,NULL,NULL);
`);
const smsCaptures=[],emailCaptures=[],auditCalls=[];
const runDispatch=vm.runInNewContext(compiledDispatch+"\ndispatchInvoiceNotificationQueue;",{
 monthlyInvoicePortalUrl:url,invoiceNoticeDetails:delivery.invoiceNoticeDetails,
 sendSms:async(_db,phone,message)=>{smsCaptures.push({phone,message});return {success:true};},
 sendMonthlyBillingEmail:async(_env,input)=>{emailCaptures.push(input);return {success:true};},
});
await runDispatch({DB:{
 prepare(sql){return {bind(...args){return {
  all:async()=>({results:noticeLedger.prepare(sql).all(...args)}),
  run:async()=>({meta:{changes:Number(noticeLedger.prepare(sql).run(...args).changes)}}),
  audit:[sql,args],
 };}};},
 async batch(stmts){
  noticeLedger.exec("BEGIN");
  try{const out=[];for(const stmt of stmts){out.push(await stmt.run());auditCalls.push(stmt.audit);}noticeLedger.exec("COMMIT");return out;}
  catch(error){noticeLedger.exec("ROLLBACK");throw error;}
 },
}});
const [paidSms,partialSms,dueSms]=smsCaptures.map(sent=>sent.message);
assert.match(paidSms,/Status: Paid/);
assert.match(paidSms,/No payment required\./);
assert.match(paidSms,/Invoice amount: BDT 525\.00/);
assert.match(paidSms,/Paid: BDT 500\.00/);
assert.match(paidSms,/Discount: BDT 25\.00/);
assert.match(paidSms,/Balance due: BDT 0\.00/);
assert.doesNotMatch(paidSms,/Due date|2026-12-12/);
assert.match(partialSms,/Status: Partial/);
assert.match(partialSms,/Paid: BDT 200\.00/);
assert.match(partialSms,/Discount: BDT 25\.00/);
assert.match(partialSms,/Balance due: BDT 300\.00/);
assert.match(dueSms,/Status: Due/);
assert.match(dueSms,/Paid: BDT 0\.00/);
assert.match(dueSms,/Balance due: BDT 525\.00/);
assert.doesNotMatch(dueSms,/Discount:/);
for(const msg of [paidSms,partialSms,dueSms]){
 assert.match(msg,/Bill month: 2026-11/);
 assert.match(msg,/https:\/\/erp\.jupiterbd\.net\/client\/login/);
}
assert.equal(emailCaptures[0].status,"paid");
assert.equal(emailCaptures[0].period,"2026-11");
assert.equal(emailCaptures[0].paidMinor,50000);
assert.equal(emailCaptures[0].discountMinor,2500);
assert.equal(auditCalls.filter(([sql])=>sql.includes("INSERT INTO invoice_notifications")).length,4);
assert.equal(noticeLedger.prepare("SELECT COUNT(*) n FROM invoice_notifications WHERE status='sent'").get().n,4);
assert.equal(noticeLedger.prepare("SELECT COUNT(*) n FROM invoice_notification_queue WHERE status='sent' AND attempts=1 AND next_attempt_at IS NULL").get().n,4);
noticeLedger.close();
console.log("PASS: actual notice dispatch selects same-invoice completed applied payments and discounts; Paid, Partial, Due verified without sending.");
for(const file of ["app/routes/billing.tsx","workers/app.ts"]){
 const s=ts.createSourceFile(file,readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true,file.endsWith("tsx")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 assert.equal(s.parseDiagnostics.length,0);
}
console.log("PASS: notification reasons safely projected, correct portal fallback, mocked email, no provider calls without setup.");
const db=new DatabaseSync(":memory:");
db.exec(`
CREATE TABLE invoices(id, invoice_number, customer_id, amount, status, issue_date, due_date, paid_date, payment_method, archived_at, created_at, billing_period);
CREATE TABLE customers(id,name,phone,mobile_number,client_code,username,monthly_bill,package_id,status,archived_at,email,mikrotik_router_id);
CREATE TABLE packages(id,mikrotik_router_id);
CREATE TABLE erp_mikrotik_routers(id,is_active,branch_id,pop_id);
CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
INSERT INTO erp_mikrotik_routers VALUES(1,1,10,100),(2,1,20,200);
INSERT INTO staff_branch_scopes VALUES(1,10,100);
CREATE TABLE payments(invoice_id,amount,advance_amount,discount_amount,payment_status);
CREATE TABLE invoice_notifications(id,invoice_id,channel,status,detail);
CREATE TABLE invoice_notification_queue(invoice_id,channel,status,last_error);
CREATE TABLE monthly_billing_settings(id,notify_sms,notify_email);
CREATE TABLE settings(key,value);
INSERT INTO monthly_billing_settings VALUES(1,0,1);
INSERT INTO customers VALUES(1,'Test Customer','01000000000',NULL,'DEMO','demo',525,NULL,'active',NULL,'demo@example.invalid',1),(2,'Other',NULL,NULL,'OTHER','other',900,NULL,'active',NULL,NULL,2);
INSERT INTO invoices VALUES(100,'DEMO',1,525,'unpaid','2026-11-01','2026-11-15',NULL,NULL,NULL,'2026-11-01','2026-11'),(101,'OLDER',1,600,'paid','2026-10-01','2026-10-15',NULL,NULL,NULL,'2026-10-01',NULL),(102,'OTHER',2,900,'unpaid','2026-11-01','2026-11-15',NULL,NULL,NULL,'2026-11-01','2026-11');
INSERT INTO payments VALUES(100,25,0,0,'completed'),(101,600,0,0,'completed'),(102,200,0,0,'completed');
INSERT INTO invoice_notifications VALUES(1,100,'email','failed','Email provider HTTP 403: PRIVATE_VALUE_FROM_PROVIDER');
INSERT INTO invoice_notification_queue VALUES(100,'email','failed','Email provider HTTP 403: PRIVATE_VALUE_FROM_PROVIDER');
`);
let role="admin",allow=true;
const route=load("app/routes/billing.tsx",{
 "./unused":null,
 "../lib/invoice-delivery":delivery,
 "../lib/invoice-whatsapp.server":{parseInvoiceWhatsappConfig:()=>null},
 "../lib/activation-invoice-writer.server":{activationInvoiceSchemaReady:async()=>false,combinedActivationSchemaReady:async()=>false},
 "../lib/activation-billing-review.server":{manualInvoiceCreationDisabled:async()=>true},
 "../lib/customer-branch-scope.server":load("app/lib/customer-branch-scope.server.ts"),
 "../lib/auth.server":{getStaffSession:async()=>({role,staffId:1}),hasPermission:(_,permission)=>permission==="billing.view"&&allow},
 "../lib/ui-fields.server":{formSections:async()=>[]},
});
let dbReads=0;
const wrapped={prepare(sql){dbReads++;function ps(args){return {bind:(...args)=>ps(args),first:async()=>db.prepare(sql).get(...args)||null,all:async()=>({results:db.prepare(sql).all(...args)})};}return ps([]);}};
const read=suffix=>route.loader({request:{url:"https://erp.example.invalid/billing"+suffix},context:{cloudflare:{env:{DB:wrapped}}}});
for(const suffix of ["","?customer=1,2","?customer=foo&limit=all","?customer=1e0"]){
 const pick=await read(suffix);
 assert.equal(pick.selectedCustomer,null);
 assert.equal(pick.invoices.length,0);
 assert.equal(pick.summary,null);
}
assert.equal(dbReads,0);
allow=false;
await assert.rejects(read("?customer=1"),error=>error.status===403);
assert.equal(dbReads,0);
allow=true;
const {invoices,summary,selectedCustomer}=await read("?customer=1&period=2026-11&limit=all");
assert.equal(invoices.length,1);
assert.equal(invoices[0].id,100);
assert.equal(selectedCustomer.id,1);
assert.equal(summary.collected,25);
assert.equal(summary.due,500);
assert.equal(summary.total,1);
assert.equal((await read("?customer_id=1&period=2026-10")).invoices[0].id,101);
role="staff";
await assert.rejects(read("?customer=2&period=2026-11"),error=>error.status===404);
assert.equal((await read("?customer=1&period=2026-11")).summary.collected,25);
const defaultMonth=await read("?customer=1");
assert.match(defaultMonth.period,/^\d{4}-\d{2}$/);
assert.ok(defaultMonth.invoices.every(row=>row.issue_date.startsWith(defaultMonth.period)));
assert.equal(invoices[0].emailDelivery.label,"Failed");
assert.equal(invoices[0].emailDelivery.reason,"Provider rejected authentication or permissions");
assert.equal(invoices[0].smsDelivery.reason,"Automatic sending is currently off");
assert.doesNotMatch(JSON.stringify(invoices),/PRIVATE_VALUE_FROM_PROVIDER|email_raw|sms_raw/);
console.log("PASS: actual invoice list loader returns two reason summaries without exposing raw provider values.");

// Actual bulk action and real SQLite: never call a provider, touch external data,
// or relax the production confirmation/branch filters.
db.exec(`
  ALTER TABLE invoice_notification_queue ADD COLUMN attempts;
  ALTER TABLE invoice_notification_queue ADD COLUMN next_attempt_at;
  ALTER TABLE invoice_notification_queue ADD COLUMN updated_at;
  CREATE UNIQUE INDEX invoice_notice_fixture_once ON invoice_notification_queue(invoice_id,channel);
  CREATE TABLE customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count);
  UPDATE customers SET phone='01000000002',email='other@example.invalid' WHERE id=2;
  INSERT INTO customers(id,name,phone,email,mikrotik_router_id) VALUES
    (3,'Older only','01000000003','before@example.invalid',1),
    (4,'No contact',NULL,NULL,1);
  INSERT INTO invoices(id,customer_id,amount,status,issue_date,billing_period,archived_at) VALUES
    (200,1,900,'unpaid','2026-12-01','2026-12',NULL),
    (202,1,525,'partial','2026-10-31','2026-11',NULL),
    (203,1,525,'cancelled','2026-11-10','2026-11',NULL),
    (204,1,525,'unpaid','2026-11-10','2026-11','2026-11-12'),
    (205,3,700,'unpaid','2026-10-01',NULL,NULL),
    (206,4,600,'overdue','2026-11-01',NULL,NULL);
`);
const scope=load("app/lib/customer-branch-scope.server.ts");
let smsConfigured=true, authenticated=true, sameOrigin=true;
const bulk=load("app/routes/api.billing-notifications.tsx",{
  "../lib/auth.server":{isSameOrigin:()=>sameOrigin,getStaffSession:async()=>authenticated?{role,staffId:1,name:"Fixture Staff",email:"staff@example.invalid"}:null,hasPermission:(_,p)=>allow&&p==="billing.create_invoice"},
  "../lib/customer-branch-scope.server":scope,
  "../lib/sms":{getSmsConfig:async()=>smsConfigured?{apiUrl:"https://sms.example.invalid"}:null},
});
const bulkDb={
  prepare(sql){
    return {bind(...args){
      assert.ok(args.length<=100,"D1 max bind count");
      return {
        all:async()=>({results:db.prepare(sql).all(...args)}),
        run:async()=>db.prepare(sql).run(...args),
      };
    }};
  },
  async batch(stmts){
    db.exec("BEGIN");
    try{const out=[];for(const stmt of stmts)out.push(await stmt.run());db.exec("COMMIT");return out;}
    catch(error){db.exec("ROLLBACK");throw error;}
  },
};
const bulkRequest=(body,keys=true)=>bulk.action({
  request:{method:"POST",headers:new Headers({"Content-Type":"application/json"}),json:async()=>body},
  context:{cloudflare:{env:{DB:bulkDb,...(keys?{RESEND_API_KEY:"fixture",INVOICE_FROM_EMAIL:"sender@example.invalid"}:{})}}},
});
const count=()=>db.prepare("SELECT count(*) n FROM customer_bulk_audit").get().n;
const notificationIds=channel=>db.prepare("SELECT invoice_id FROM invoice_notification_queue WHERE channel=? ORDER BY invoice_id").all(channel).map(x=>x.invoice_id);
role="staff";
const selected={channel:"sms",ids:[1,3,4],period:"2026-11"};
for(const invalid of [undefined,null,"","2026-13","2026-1","2026-11\n","2101-01","2026-11 OR 1=1",["2026-11"]]){
  assert.equal((await bulkRequest({...selected,period:invalid})).status,400);
}
assert.equal((await bulkRequest({...selected,invoiceSelection:"latest_due"})).status,400);
sameOrigin=false;assert.equal((await bulkRequest(selected)).status,403);sameOrigin=true;
authenticated=false;assert.equal((await bulkRequest(selected)).status,401);authenticated=true;
allow=false;assert.equal((await bulkRequest(selected)).status,403);allow=true;
assert.equal((await bulkRequest({...selected,ids:[1,2]})).status,404,"out-of-scope member rejects the entire selection");
smsConfigured=false;assert.equal((await bulkRequest(selected)).status,503);smsConfigured=true;
assert.equal((await bulkRequest({...selected,channel:"email"},false)).status,503);
assert.equal(count(),0);
assert.deepEqual(notificationIds("sms"),[]);
const accepted=await bulkRequest(selected);
assert.equal(accepted.status,202);
const resultBulk=await accepted.json();
assert.equal(resultBulk.period,"2026-11");
assert.equal(resultBulk.queued,1);
assert.equal(resultBulk.no_invoice,1);
assert.equal(resultBulk.no_contact,1);
assert.match(db.prepare("SELECT summary FROM customer_bulk_audit").get().summary,/2026-11/);
assert.deepEqual(notificationIds("sms"),[202],"use billing_period over issue_date; skip newer month, canceled and archived invoices");
assert.equal((await (await bulkRequest(selected)).json()).already_queued,1);
assert.equal((await (await bulkRequest({...selected,channel:"email"})).json()).queued,1,"separate channels retain independent deduplication");
assert.deepEqual(notificationIds("email"),[100,202]);
assert.equal((await (await bulkRequest({...selected,period:"2026-09"})).json()).no_invoice,3,"never fall back to another month");
const paidOctober={...selected,ids:[1],period:"2026-10"};
assert.equal((await (await bulkRequest(paidOctober)).json()).queued,1,"Paid invoice is available in selected-month mode");
assert.equal((await (await bulkRequest(paidOctober)).json()).already_queued,1,"Paid invoice preserves per-channel deduplication");
assert.equal((await (await bulkRequest({...paidOctober,channel:"email"})).json()).queued,1,"Paid invoice can also be emailed");
assert.equal((await (await bulkRequest({...selected,ids:[3],period:"2026-10"})).json()).queued,1,"NULL billing period falls back to issue month");
assert.deepEqual(notificationIds("sms"),[101,202,205]);
assert.equal((await (await bulkRequest({channel:"sms",ids:[1],invoiceSelection:"latest_due"})).json()).queued,1,"Client List retains its explicitly confirmed latest-due option");
assert.deepEqual(notificationIds("sms"),[101,200,202,205]);
const maxClients=Array.from({length:100},(_,i)=>1000+i);
const newClient=db.prepare("INSERT INTO customers(id,phone,mikrotik_router_id) VALUES(?, '01000000001', 1)");
const newInvoice=db.prepare("INSERT INTO invoices(id,customer_id,status,issue_date) VALUES(?,?,?,'2026-11-01')");
for(const id of maxClients){newClient.run(id);newInvoice.run(id,id,["paid","partial","unpaid"][id%3]);}
assert.equal((await (await bulkRequest({...selected,ids:maxClients})).json()).queued,100);
assert.equal((await bulkRequest({...selected,ids:[1,...maxClients]})).status,400);
assert.equal((await (await bulkRequest({...selected,ids:maxClients})).json()).already_queued,100);
assert.equal(db.prepare("SELECT COUNT(*) n FROM invoices").get().n,109,"notice requests never generate bills");
db.close();
console.log("PASS: selected-month bulk notices use actual scoped SQLite queries, cap 100, explicit Client List compatibility and channel deduplication.");
