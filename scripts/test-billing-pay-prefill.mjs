import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import ts from "typescript";

const require=createRequire(import.meta.url);
const db=new DatabaseSync(":memory:");
db.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code,name,phone,username,monthly_bill,expire_date,billing_status,present_address,address,box_id,package_id,archived_at);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name);
 CREATE TABLE config_options(id INTEGER PRIMARY KEY,name,parent_id);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,amount,status,package_id,billing_period,archived_at,due_date,issue_date TEXT DEFAULT (datetime('now')));
 CREATE TABLE payments(id INTEGER PRIMARY KEY, invoice_id, amount, discount_amount, payment_status);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,action,module,entity_type,entity_id,after_json);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name,is_active);
 INSERT INTO staff VALUES(1,'Cashier',1);
 INSERT INTO customers(id,name,client_code) VALUES(1,'First account','ONE'),(2,'Second account','TWO'),(3,'Third account','THREE');
 INSERT INTO customers(id,name,client_code,archived_at) VALUES(4,'Archived account','FOUR','2026-01-01');
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<501)
 INSERT INTO invoices(id,invoice_number,customer_id,amount,status,due_date,issue_date) SELECT i,'OTHER-'||i,1,20,'unpaid','2020-01-01','2020-01-01' FROM n;
 INSERT INTO invoices(id,invoice_number,customer_id,amount,status,due_date,issue_date) VALUES(502,'ONLY-SECOND',2,100,'partial','2026-01-01','2025-12-15');
 INSERT INTO payments VALUES(1,502,40,5,'completed'),(2,502,5,0,'pending');
`);
function statement(sql,bindings=[]){
 const query=db.prepare(sql);
 return {bind:(...args)=>statement(sql,args),first:async()=>query.get(...bindings),all:async()=>({results:query.all(...bindings)})};
}
const sqlSource=readFileSync("app/routes/daily-collection.tsx","utf8");
const source=ts.transpileModule(sqlSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const metadataSource=readFileSync("app/lib/payment-referenced-months.ts","utf8");
const metadataExports={};
vm.runInNewContext(ts.transpileModule(metadataSource,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:metadataExports});
const pickerExports={};
vm.runInNewContext(ts.transpileModule(readFileSync("app/components/SearchableMultiPicker.tsx","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText,
 {exports:pickerExports,require(id){if(id.endsWith(".css"))return {};return require(id);}});
let data;
const exports={};
const staff={role:"admin",staffId:1,name:"Cashier",permissions:["*"]};
const approvalPermissions={};
const fixtureAuth={getStaffSession:async()=>staff,hasPermission:(session,permission)=>session.permissions.includes("*")||session.permissions.includes(permission)};
vm.runInNewContext(ts.transpileModule(readFileSync("app/lib/daily-collection-permissions.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:approvalPermissions,require(name){if(name==="./auth.server")return fixtureAuth;throw Error("Unexpected permissions dependency "+name);}});
vm.runInNewContext(source,{exports,Request,Response,URL,URLSearchParams,Intl,Date,console,
 require(id){
   if(id.endsWith(".css"))return {};
   if(id==="react"||id==="react/jsx-runtime")return require(id);
   if(id==="react-router")return {Form:props=>React.createElement("form",props),Link:({to,children})=>React.createElement("a",{href:to},children),useLoaderData:()=>data,useNavigate:()=>()=>{},useRevalidator:()=>({})};
   if(id.endsWith("SearchableMultiPicker"))return pickerExports;
   if(id.endsWith("daily-collection-permissions.server"))return approvalPermissions;
   if(id.endsWith("auth.server"))return fixtureAuth;
   if(id.endsWith("use-ui-language"))return {useUiLanguage:()=>({t:value=>value,language:"en"})};
   if(id.endsWith("invoice-presentation"))return {printedBrand:async()=>({companyName:"Fixture ISP",logo:"/jupiter-logo.svg",address:"Fixture business address",showLogo:true})};
   if(id.endsWith("ui-settings.server"))return {requirePrint:async()=>{}};
   if(id.endsWith("payment-referenced-months"))return metadataExports;
   if(id.endsWith("BillingStatusAction"))return {QuickCollectDialog:props=>React.createElement("span",{"data-shared-customer":props.customerId})};
   if(id.endsWith("customer-branch-scope.server"))return {};
   throw Error("Unexpected dependency "+id);
 }});
const load=id=>exports.loader({request:new Request("https://erp.test/billing/collections?customer_id="+id),context:{cloudflare:{env:{DB:{prepare:statement}}}}});
data=await load(2);
assert.equal(data.initialCustomer.id,2);
assert.deepEqual(Array.from(data.invoices,x=>x.id),[502]);
assert.equal(data.invoices[0].billing_period,'2025-12','Legacy invoice month follows its issue date, not its later due date');
db.exec("UPDATE invoices SET billing_period='2026-01' WHERE id=502");
assert.equal((await load(2)).invoices[0].billing_period,'2026-01','An explicit billing period remains authoritative');
db.exec('UPDATE invoices SET billing_period=NULL WHERE id=502');
const linked=renderToStaticMarkup(React.createElement(exports.default));
assert.match(linked,/Second account/);
assert.match(linked,/data-shared-customer="2"/);
assert.match(linked,/TWO/);
assert.doesNotMatch(linked,/First account|Collection Ledger|receive-form/i);
staff.permissions=["payments.view"];
data=await load(2);
const viewer=renderToStaticMarkup(React.createElement(exports.default));
assert.doesNotMatch(viewer,/data-shared-customer|class="receive-form"/);
staff.permissions=["*"];
data=await load(3);
const paid=renderToStaticMarkup(React.createElement(exports.default));
assert.match(paid,/Third account/);
assert.match(paid,/data-shared-customer="3"/);
assert.match(paid,/\/customers\/3\?tab=payments/);
assert.doesNotMatch(paid,/<button type="submit"|Second account/);
for(const id of [0,4,999])await assert.rejects(load(id),error=>error.status===404);
console.log("PASS selected customer, exact outstanding invoice beyond 500 rows, pending discounts, no due, archived and invalid customer.");

// Exercise the unlinked ledger too: toolbar GET forms previously sent an empty
// customer_id (404) and dropped the selected period/zone. Use actual rendering
// and resubmit its fields through the real loader, with only fixture SQLite.
for(const column of ['customer_id','received_by','entry_by','approved_by','advance_amount','payment_method','transaction_id','reference','payment_date','approved_at','notes','created_at'])db.exec('ALTER TABLE payments ADD COLUMN '+column);
db.exec(`
 ALTER TABLE config_options ADD COLUMN category;
 ALTER TABLE config_options ADD COLUMN status;
 CREATE TABLE payment_change_history(id INTEGER PRIMARY KEY,payment_id,field_name,old_value,new_value,created_at,changed_by);
 INSERT INTO config_options VALUES(10,'North zone',NULL,'zone','active'),(20,'North subzone',10,'sub-zone','active'),(30,'North box',20,'box','active');
 UPDATE customers SET box_id=30,username='second-pppoe' WHERE id=2;
 UPDATE payments SET customer_id=2,received_by=1,entry_by=1,approved_by=1,advance_amount=0,payment_method='cash',payment_date='2026-11-14',notes='Fixture collection' WHERE id=1;
`);
const ledger=query=>exports.loader({request:new Request('https://erp.test/billing/collections?'+query),context:{cloudflare:{env:{DB:{prepare:statement}}}}});
const formInputs=form=>{
 const values=new URLSearchParams();
 for(const [input] of form.matchAll(/<input\b[^>]*>/g)){
  const name=input.match(/\bname="([^"]*)"/)?.[1],value=input.match(/\bvalue="([^"]*)"/)?.[1]??'';
  if(name)values.append(name,value);
 }
 return values;
};
for(const [period,periodValue,from,to] of [['daily','2026-11-14','2026-11-14','2026-11-14'],['monthly','2026-11','2026-11-01','2026-11-30'],['yearly','2026','2026-01-01','2026-12-31']]){
 const filters=new URLSearchParams({period,period_value:periodValue,zone:'10',q:'Second',username:'second-pppoe',received_by:'1',approved_by:'1',entry_by:'1',method:'cash',status:'completed',limit:'25',page:'5'});
 data=await ledger(filters);
 assert.equal(data.initialCustomer,null);assert.equal(data.total,1);
 assert.ok(data.invoices.length>0&&data.invoices.every(invoice=>invoice.billing_period==='2020-01'),'Unlinked invoice picker uses the same issue-date fallback');
 const html=renderToStaticMarkup(React.createElement(exports.default));
 const forms=Array.from(html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g),match=>match[0]);
 const localForms=forms.filter(form=>/type="search"/.test(form));
 assert.equal(localForms.length,1);
 const search=localForms[0];
 assert.match(search,/<form[^>]*method="get"/);assert.match(search,/<form[^>]*action="\/billing\/collections"/);
 assert.equal((search.match(/name="q"/g)||[]).length,1);
 assert.equal((search.match(/<button[^>]*type="submit"/g)||[]).length,1,'Daily collection retains exactly one local search submit');
 const pageSize=forms.find(form=>/<select[^>]*name="limit"/.test(form));
 assert.ok(pageSize,'Page-size form remains available');
 for(const form of [search,pageSize]){
  const submitted=formInputs(form);
  for(const key of ['period','period_value','zone','q','username','received_by','approved_by','entry_by','method','status'])assert.equal(submitted.get(key),filters.get(key),'Toolbar retains '+key);
  assert.equal(submitted.has('customer_id'),false,'Normal ledger must never submit an empty linked-customer ID');
  assert.equal(submitted.has('page'),false,'Search/page-size change resets old pagination');
  submitted.set('limit',form===pageSize?'50':submitted.get('limit'));
  submitted.set('q','Second account');
  const result=await ledger(submitted);
  assert.equal(result.total,1);assert.equal(result.page,1);assert.equal(result.from,from);assert.equal(result.to,to);assert.equal(result.zone,'10');
 }
 assert.ok(forms.every(form=>!formInputs(form).has('customer_id')),'Main filter also omits an absent linked-customer ID');
}
await assert.rejects(ledger('customer_id='),error=>error.status===404,'Invalid explicit customer IDs still fail closed');
db.exec(readFileSync("migrations/0162_payment_referenced_months.sql","utf8"));
db.prepare("UPDATE payments SET referenced_months_json=? WHERE id=1").run('["2026-10","2026-12"]');
data=await ledger("period=daily&period_value=2026-11-14");
assert.equal(data.referencedMonthsAvailable,true);
const savedTagRow=db.prepare("SELECT referenced_months_json FROM payments WHERE id=1").get();
assert.equal(savedTagRow.referenced_months_json,'["2026-10","2026-12"]');
assert.deepEqual(Array.from(metadataExports.readReferencedMonths(savedTagRow.referenced_months_json)),["2026-10","2026-12"]);
const publicTaggedPayment=data.payments.find(payment=>payment.id===1);
assert.ok(publicTaggedPayment,"Expected the fixture's exact authorized payment in the scoped ledger");
assert.deepEqual(Array.from(publicTaggedPayment.referenced_months),["2026-10","2026-12"]);
assert.equal(publicTaggedPayment.referenced_months_json,undefined,"Only sanitized tags are exposed");
assert.match(renderToStaticMarkup(React.createElement(exports.default)),/Referenced months: 2026-10, 2026-12 · Not separate invoice payments/);

console.log('PASS actual Daily Collection GET forms: native local submit, historical daily/monthly/yearly periods and zone/staff filters retained, no empty customer_id, real loader round trips.');


// A removed Pending collection must stay out of all daily collection statements.
// An ordinary rejection stays visible with its original reason, without any collections.
db.exec(`
 INSERT INTO payments(id,invoice_id,customer_id,amount,advance_amount,discount_amount,payment_status,payment_date,payment_method,notes)
 VALUES (901,502,2,25,0,0,'rejected','2026-11-14','cash','Removed fixture'),
        (902,502,2,40,0,0,'rejected','2026-11-14','cash','Rejected fixture');
 INSERT INTO erp_audit_logs VALUES(1,'payment.deleted','payments','payment','901','{"reason":"Duplicate"}'),
                                 (2,'payment.rejected','payments','payment','902','{"reason":"Invalid voucher"}');
`);
data=await ledger('from=2026-11-14&to=2026-11-14&status=rejected');
assert.equal(data.total,1);
assert.equal(data.summary.received,0);
assert.deepEqual(Array.from(data.payments,p=>p.id),[902]);
assert.equal(data.payments[0].rejection_reason,'Invalid voucher');
assert.match(renderToStaticMarkup(React.createElement(exports.default)),/Invalid voucher/);
data=await ledger('from=2026-11-14&to=2026-11-14');
assert.deepEqual(Array.from(data.payments,p=>p.id).sort((a,b)=>a-b),[1,902]);
console.log('PASS soft-deleted records excluded from ledger rows and totals, distinct from regular rejection with visible reason.');

db.exec("UPDATE payments SET created_at='2026-11-13 20:09:34' WHERE id=1");
db.exec(`INSERT INTO erp_audit_logs VALUES(3,'payment.completed','payments','payment','1','{"reason":"Receipt verified"}')`);
data=await ledger('from=2026-11-14&to=2026-11-14&status=completed');
assert.equal(data.payments[0].approval_reason,'Receipt verified');
const timestamps=renderToStaticMarkup(React.createElement(exports.default));
assert.doesNotMatch(timestamps,/Entry:.*02:09:34/);
assert.match(timestamps,/dateTime="2026-11-14"><span>14 Nov 2026<\/span><\/time>/,'Payment date alone has no invented time');
assert.match(timestamps,/2026-11-13T20:09:34.000Z[^>]*><strong>02:09:34/,'UTC entry timestamp shows exact Dhaka seconds across midnight');
data=await ledger('from=2026-11-14&to=2026-11-14');
const totals=renderToStaticMarkup(React.createElement(exports.default));
assert.match(totals,/data-collection-total="received">৳40.00</);
assert.match(totals,/data-collection-total="discount">৳5.00</);
assert.match(totals,/<header class="collection-report-brand">[\s\S]*?<img[^>]*src="\/jupiter-logo\.svg"/,'Printed report includes configured logo');
assert.match(totals,/<strong>Fixture ISP<\/strong><address>Fixture business address<\/address>/,'Printed report includes configured company name and address');
assert.match(totals,/role="region" tabindex="0"[^>]*aria-describedby="collection-scroll-hint"/i,'The horizontally scrollable table has a keyboard target and visible swipe instructions');
db.close();

