import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";
const load=(file,deps={})=>{
  const exports={};
  const source=readFileSync(file,"utf8");
  const result=ts.transpileModule(source,{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal(result.diagnostics.length,0);
  vm.runInNewContext(result.outputText,{exports,URL,Intl,Response,fetch:deps.fetch,require:key=>deps[key]});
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
const worker=readFileSync("workers/app.ts","utf8");
assert.match(worker,/const portalUrl=monthlyInvoicePortalUrl\(/);
for(const file of ["app/routes/billing.tsx","workers/app.ts"]){
 const s=ts.createSourceFile(file,readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true,file.endsWith("tsx")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 assert.equal(s.parseDiagnostics.length,0);
}
console.log("PASS: notification reasons safely projected, correct portal fallback, mocked email, no provider calls without setup.");
const {DatabaseSync}=await import("node:sqlite");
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
db.close();
console.log("PASS: actual invoice list loader returns two reason summaries without exposing raw provider values.");
