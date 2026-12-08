#!/usr/bin/env node
// Synthetic statements and real SQL in memory only. No provider, D1, device,
// customer data, credentials, settlement or network call is used by this suite.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import {renderToStaticMarkup} from "react-dom/server";
import * as mobile from "../app/lib/mfs-personal-parser.mjs";

function load(file,dependencies={}){
 const built=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,reportDiagnostics:true,
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
 assert.deepEqual((built.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error),[],file);
 const exports={};
 Function("exports","require",built.outputText)(exports,name=>{
  assert.ok(Object.hasOwn(dependencies,name),"Unexpected import "+name+" in "+file);return dependencies[name];
 });return exports;
}
const auth=load("app/lib/auth.server.ts");
const policy=load("app/lib/payment-tenant-policy.server.ts");
const scope=load("app/lib/payment-settings-access.server.ts",{"./auth.server":auth,"./payment-tenant-policy.server":policy});
const statement=load("app/lib/payment-statement.ts",{"./client-import":load("app/lib/client-import.ts"),"./mfs-personal-parser.mjs":mobile});
const settlement=load("app/lib/payment-settlement.server.ts",{
 "./payment-invoice-accounting.server":load("app/lib/payment-invoice-accounting.server.ts"),
 "./auth.server":auth,"./payment-tenant-policy.server":policy,
 "./payment-settlement.constants":load("app/lib/payment-settlement.constants.ts"),
 "./customer-connection.server":{linkedCustomerRouter:()=>{throw Error("No router calls permitted");}},
});
const server=load("app/lib/payment-statement.server.ts",{
 "./auth.server":auth,"./payment-settings-access.server":scope,"./payment-tenant-policy.server":policy,
 "./payment-settlement.server":settlement,"./payment-statement":statement,
});
const route=load("app/routes/api.unmatched-payments.tsx",{
 "../lib/auth.server":{...auth,getStaffSession:async env=>env.staff??null},"../lib/payment-statement.server":server,
});

// All supplied export column families; fixture identities are synthetic.
const families=[
 {"Trxn.ID":"SYNBK001",FromWallet:"8801700000001",Amount:"525.00","Ref/CCode":"7190",ForType:"BKASH_PAYBILL"},
 {"Trxn.ID":"SYNBK002",FromWallet:"01700000002",Amount:"525.0","Trxn.Ref.":"252",TypeFor:"BKASH_WEBHOOK"},
 {"Transaction ID":"SYNNA001",Payer:"01900000001",Amount:"525.00",Reference:"1592",Type:"NAGAD_PAYBILL"},
];
for(const [index,input] of families.entries()){
 const record=statement.normalizeStatementRow(input,index+1);assert.deepEqual(record.errors,[]);
 assert.equal(record.row.amountMinor,52500);assert.equal(record.row.provider,index===2?"nagad":"bkash");
 assert.equal(record.row.rowNumber,index+1);
}
assert.equal(statement.normalizeStatementRow(families[0]).row.payerPhone,"01700000001");
for(const [raw,expected] of [["120",12000],["525.0",52500],["1,050.25",105025],["525,000.01",52500001],["0.01",1],["100000000",10000000000]])
 assert.equal(statement.statementAmountMinor(raw),expected,raw);
for(const raw of ["-1","0","0.00","1e3","1.001","1,00","1 050","NaN",Infinity,100000000.01,{},"100000001"])
 assert.equal(statement.statementAmountMinor(raw),null,String(raw));
assert.deepEqual(statement.statementReferenceHints("Id 313 >> 313"),[{code:"313",method:"arrow"}]);
assert.deepEqual(statement.statementReferenceHints("Id no 522 Age 120tk pathano hoise"),[{code:"522",method:"label"}]);
assert.deepEqual(statement.statementReferenceHints("Customer code: NBQP312"),[{code:"NBQP312",method:"label"}]);
assert.equal(statement.statementReferenceHints("id 313; id 522").length,2);
for(const raw of ["NBQP312","Sent 525 taka at 12:20","01700000001","A >> B >> C","Id 313 >>","Id 313 >> 313 for 525"])
 assert.deepEqual(statement.statementReferenceHints(raw),[],raw);
assert.ok(statement.normalizeStatementRow({...families[0],Currency:"USD"}).errors.length);
assert.ok(statement.normalizeStatementRow({...families[0],Amount:"=500+25"}).errors.length);
assert.ok(statement.normalizeStatementRow({...families[0],Reference:"different"}).errors.length);
assert.ok(statement.normalizeStatementRow({...families[0],FromWallet:"01200000000"}).errors.length);

const header="Trxn.ID,FromWallet,Amount,Ref/CCode,ForType";
const csv=rows=>header+"\n"+rows.map(([id,reference="7190",payer="01700000001",amount="525.00",channel="BKASH_PAYBILL"])=>
 [id,payer,amount,reference,channel].map(value=>'"'+String(value).replaceAll('"','""')+'"').join(",")).join("\n");
assert.equal(statement.parsePaymentStatement("\uFEFF"+csv([["BOM0001","7190","01700000001","1,050.25"]]))[0].row.amountMinor,105025);
assert.equal(statement.parsePaymentStatement(csv([["ALPHA001","NBQP312"]]))[0].row.reference,"NBQP312");
assert.throws(()=>statement.parsePaymentStatement(header),/transaction/);
assert.throws(()=>statement.parsePaymentStatement("Trxn.ID,Transaction ID,Amount,Type\nA001,B001,525,BKASH_WEBHOOK"),/Multiple/);
assert.throws(()=>statement.parsePaymentStatement("Trxn.ID,Amount\nTEST001,525"),/channel/);
assert.throws(()=>statement.parsePaymentStatement(csv(Array.from({length:101},(_,i)=>["LIMIT"+i]))),/limit/);
assert.throws(()=>statement.parsePaymentStatement("x".repeat(statement.statementMaxBytes+1)),/128 KiB/);
assert.throws(()=>statement.parsePaymentStatement(header+'\n"unterminated'),/unclosed/);

assert.deepEqual(statement.planStatementAllocation(105000,[{invoiceId:1,invoiceNumber:"OLD",outstandingMinor:52500},{invoiceId:2,invoiceNumber:"NEW",outstandingMinor:52500}]),{
 allocations:[{invoiceId:1,invoiceNumber:"OLD",amountMinor:52500,remainingMinor:0},{invoiceId:2,invoiceNumber:"NEW",amountMinor:52500,remainingMinor:0}],unallocatedMinor:0,
});
assert.equal(statement.planStatementAllocation(105001,[{invoiceId:1,invoiceNumber:"OLD",outstandingMinor:52500}]).unallocatedMinor,52501);
assert.throws(()=>statement.planStatementAllocation(1.5,[]),/Invalid/);
assert.throws(()=>statement.planStatementAllocation(100,[{invoiceId:1,invoiceNumber:"X",outstandingMinor:0.5}]),/balance/);

const owner={staffId:1,name:"Synthetic Owner",email:"owner@example.invalid",role:"admin",permissions:["payments.unmatched.view","payments.create","payment.configure","payments.settlement.settings"]};
function readonlyDb(sql){
 const calls=[];
 return {calls,prepare(query){
  assert.match(query,/^\s*SELECT\b/i,"Statement preview must execute SELECT only");calls.push(query);
  function bound(values=[]){return {bind:(...next)=>bound(next),all:async()=>({results:sql.prepare(query).all(...values)}),first:async()=>sql.prepare(query).get(...values)??null,
   run:()=>assert.fail("Preview attempted a write")};}return bound();
 },batch:()=>assert.fail("Preview attempted a batch write")};
}
function fixture(){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,phone TEXT,archived_at TEXT);
 CREATE TABLE legacy_client_codes(client_code TEXT COLLATE NOCASE PRIMARY KEY,customer_id INTEGER,recorded_at TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_number TEXT,amount REAL,status TEXT,issue_date TEXT,due_date TEXT,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT,transaction_id TEXT,reference TEXT);
 CREATE TABLE payment_reference_registry(normalized_reference TEXT);
 CREATE TABLE unmatched_payments(transaction_reference TEXT);
 CREATE TABLE payment_checkout_attempts(provider_transaction_id TEXT);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO customers VALUES(7,'CURRENT-7','customer7','01700000001',NULL),(8,'CURRENT-8','NBQP312','01700000002',NULL),
 (9,'313','customer9','01700000003',NULL),(10,'522','customer10','01700000004',NULL),(11,'ARCHIVED','customer11','01700000005','2025-01-01'),
 (12,'PHONE-A','customer12','01700000009',NULL),(13,'PHONE-B','customer13','8801700000009',NULL),
 (14,'COLLISION','customer14','01700000006',NULL),(15,'Id no 522','customer15','01700000007','2025-01-01'),
 (7190,'NOT-THE-CODE','customer7190','01700000008',NULL);
 INSERT INTO legacy_client_codes VALUES('7190',7,NULL),('252',7,NULL),('1592',8,NULL),('OLD-ARCHIVED',11,NULL),('COLLISION',7,NULL);
 INSERT INTO invoices VALUES(100,7,'INV-OLD',525,'unpaid','2026-01-01','2026-01-10',NULL),(101,7,'INV-NEW',525,'partial','2026-02-01','2026-02-10',NULL),
 (102,7,'INV-PAID',1000,'paid','2025-01-01','2025-01-10',NULL),(103,7,'INV-ARCHIVED',1000,'unpaid','2025-01-01','2025-01-10','2025-02-01'),
 (104,8,'INV-OTHER',999,'unpaid','2026-01-01','2026-01-10',NULL),(105,7,'INV-CANCELLED',1000,'cancelled','2025-01-01','2025-01-10',NULL);
 INSERT INTO payment_reference_registry VALUES('known001');
 INSERT INTO payments VALUES(1,999,7,10,0,'completed','KNOWN002','KNOWN003');
 INSERT INTO unmatched_payments VALUES('KNOWN004');
 INSERT INTO payment_checkout_attempts VALUES('KNOWN005');`);
 const DB=readonlyDb(sql),env={DB,staff:owner,PAYMENT_POLICY_MODE:"owner_standalone"};return {sql,env,DB};
}
const request=(body,origin="https://erp.example.invalid",method="POST")=>new Request("https://erp.example.invalid/api/unmatched-payments",{
 method,headers:{"Content-Type":"application/json",...(origin?{Origin:origin}:{})},body:JSON.stringify(body),
});
async function preview(f,rows,extra={},staff=f.env.staff){
 const input={intent:"preview_statement",csv:csv(rows),...extra};
 const response=await server.previewPaymentStatement(f.env,staff,request(input),input);
 return {response,body:await response.json()};
}
function snapshot(sql){return JSON.stringify(sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(({name})=>[name,sql.prepare('SELECT * FROM "'+name+'"').all()]));}

const f=fixture(),before=snapshot(f.sql);
let result=await preview(f,[["EXACT001","7190","01700000002","1050"]]);
assert.equal(result.response.status,200);assert.match(result.response.headers.get("Cache-Control"),/no-store/);
assert.equal(result.body.preview.mode,"preview_only");assert.equal(result.body.preview.verified,false);
assert.match(result.body.preview.message,/Each row previews current invoice balances independently/);
assert.equal(result.body.preview.rows[0].status,"exact_reference");assert.equal(result.body.preview.rows[0].customerId,7);
assert.deepEqual(result.body.preview.rows[0].allocation.allocations.map(row=>[row.invoiceId,row.amountMinor]),[[100,52500],[101,52500]]);
assert.equal(result.body.preview.rows[0].allocation.unallocatedMinor,0);
assert.ok(!JSON.stringify(result.body).includes("owner@example.invalid"));

result=await preview(f,[["ARROW001","Id 313 >> 313"],["TEXT0001","Id no 522 Age 120tk pathano hoise"],["ALPHA001","nbqp312"],
 ["PHONE001","","8801700000001"],["OTHER001","NOT-MIGRATED","01700000001"],["ARCH0001","OLD-ARCHIVED","01700000001"],
 ["AMBIG001","COLLISION"],["AMBIG002","","01700000009"],["AMBIG003","id 313; id 522"],["OWNED001","Id no 522"]]);
assert.deepEqual(result.body.preview.rows.map(row=>row.status),["reference_review","reference_review","exact_reference","phone_review","unmatched","unmatched","ambiguous_reference","ambiguous_reference","ambiguous_reference","unmatched"]);
assert.deepEqual(result.body.preview.rows.slice(0,4).map(row=>row.customerId),[9,10,8,7]);
for(const row of result.body.preview.rows.slice(4)){assert.equal(row.customerId,undefined);assert.equal(row.allocation,undefined);}
assert.equal(snapshot(f.sql),before,"Preview changed persistent records");

result=await preview(f,Array.from({length:5},(_,i)=>["known00"+(i+1)]));
assert.ok(result.body.preview.rows.every(row=>row.status==="duplicate_recorded"));
const pageRows=Array.from({length:11},(_,i)=>[i===10?"PAGE0000":"PAGE000"+i]);
result=await preview(f,pageRows);assert.equal(result.body.preview.pages,2);assert.equal(result.body.preview.rows.length,10);
assert.equal(result.body.preview.rows[0].status,"duplicate_file");
result=await preview(f,pageRows,{page:2});assert.equal(result.body.preview.rows[0].status,"duplicate_file");
for(const page of [0,-1,1.5,"1",3])assert.equal((await preview(f,pageRows,{page})).response.status,400);
result=await preview(f,[["INVALID1","7190","01700000001","-525"]]);
assert.equal(result.body.preview.rows[0].status,"invalid");assert.equal(result.body.preview.rows[0].row,null);

// Pending entries reserve invoice balance; rejected entries and wrong-customer
// rows do not. No summary mutates an invoice, payment, registry or ledger.
f.sql.exec("INSERT INTO payments VALUES(2,100,7,100,25,'pending','PENDING1',NULL),(3,100,7,200,0,'rejected','REJECTED1',NULL),(4,100,8,300,0,'completed','FOREIGN1',NULL)");
const withPending=snapshot(f.sql);
result=await preview(f,[["PARTIAL1","7190","01700000001","1050"]]);
assert.deepEqual(result.body.preview.rows[0].allocation.allocations.map(row=>[row.invoiceId,row.amountMinor]),[[100,40000],[101,52500]]);
assert.equal(result.body.preview.rows[0].allocation.unallocatedMinor,12500);
assert.equal(snapshot(f.sql),withPending);
f.sql.prepare("DELETE FROM legacy_client_codes WHERE client_code='7190'").run();
result=await preview(f,[["MIGRATE1","7190","01700000001"]]);
assert.equal(result.body.preview.rows[0].status,"unmatched","Numeric ERP row ID must never substitute for a legacy mapping");

// Permission, trusted installation identity, branch restrictions and origin
// checks fail before exposing any customer match or invoice information.
const denied=fixture();
for(const staff of [{...owner,permissions:[]},{...owner,role:"manager"},{...owner,permissions:owner.permissions.filter(p=>p!=="payments.create")}])
 assert.equal((await preview(denied,[["DENIED01"]],{},staff)).response.status,403);
denied.sql.exec("INSERT INTO staff_branch_scopes VALUES(1,2,NULL)");
assert.equal((await preview(denied,[["DENIED02"]])).response.status,403);
assert.equal(denied.DB.calls.some(query=>query.includes("FROM customers")),false);
for(const mode of [undefined,"central_managed","invalid"]){
 const isolated=fixture();isolated.env.PAYMENT_POLICY_MODE=mode;
 assert.equal((await preview(isolated,[["DENIED03"]],{tenant:"owner_standalone"})).response.status,403);
}
for(const origin of [undefined,"https://other.example.invalid"]){
 const isolated=fixture(),input={csv:csv([["ORIGIN01"]])};
 const response=await server.previewPaymentStatement(isolated.env,owner,request(input,origin===undefined?null:origin),input);
 assert.equal(response.status,403);assert.equal(isolated.DB.calls.length,0);
}
const managed=fixture(),policySql=new DatabaseSync(":memory:");
policySql.exec(`CREATE TABLE saas_payment_grants(tenant_id TEXT,grant_key TEXT,enabled INTEGER);
 CREATE TABLE saas_tenants(tenant_id TEXT,state TEXT);CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);
 CREATE TABLE saas_module_grants(tenant_id TEXT,module_key TEXT,enabled INTEGER);
 INSERT INTO saas_tenants VALUES('tenant-test','active');INSERT INTO saas_licenses VALUES('tenant-test',0,NULL);
 INSERT INTO saas_module_grants VALUES('tenant-test','payments',1);`);
Object.assign(managed.env,{PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-test",PAYMENT_POLICY_DB:readonlyDb(policySql),staff:{...owner,role:"super_admin"}});
result=await preview(managed,[["GRANT001"]]);assert.equal(result.body.preview.rows[0].status,"gateway_denied");
assert.equal(managed.DB.calls.length,0,"Denied gateway must not read customer/payment records");
policySql.exec("INSERT INTO saas_payment_grants VALUES('tenant-test','gateway.bkash_paybill',1),('tenant-test','feature.paybill_webhook',1)");
result=await preview(managed,[["GRANT002"]]);assert.equal(result.body.preview.rows[0].status,"exact_reference");
managed.env.DB={prepare:()=>{throw Error("Synthetic database unavailable");}};
result=await preview(managed,[["GRANT003"]]);assert.equal(result.response.status,503);assert.equal(result.body.preview,undefined);

const large=fixture();
for(let i=0;i<101;i++)large.sql.prepare("INSERT INTO invoices VALUES(?,9,?,1,'unpaid','2026-01-01','2026-01-10',NULL)").run(1000+i,"MANY"+i);
result=await preview(large,[["LARGE001","313"]]);assert.equal(result.body.preview.rows[0].allocationUnavailable,true);assert.equal(result.body.preview.rows[0].allocation,undefined);

// The actual existing API routes the new intent without requiring assignment
// permission, but the existing mutation remains separately authorized.
const api=fixture(),input={intent:"preview_statement",csv:csv([["ROUTE001"]])};
const response=await route.action({context:{cloudflare:{env:api.env}},request:request(input)});
assert.equal(response.status,200);assert.equal((await response.json()).preview.verified,false);
assert.equal((await route.action({context:{cloudflare:{env:api.env}},request:request({unmatched_payment_id:1,invoice_id:100})})).status,403);
api.env.staff=null;assert.equal((await route.action({context:{cloudflare:{env:api.env}},request:request(input)})).status,403);
assert.equal(await server.boundedStatementRequest(request([])),null);
assert.equal(await server.boundedStatementRequest(new Request("https://erp.example.invalid",{method:"POST",body:"{"})),null);
assert.equal(await server.boundedStatementRequest(request({csv:"x".repeat(262144)})),null);
assert.deepEqual(await server.boundedStatementRequest(request({intent:"preview_statement",csv:"x"})),{intent:"preview_statement",csv:"x"});
assert.equal(await server.boundedStatementRequest(new Request("https://erp.example.invalid",{method:"POST",body:new Uint8Array([0xff,0x80])})),null);

// Render the real page with synthetic loader grants. Existing sections remain
// present, and statement upload is completely hidden without preview access.
let canPreviewStatement=true;
const ui=load("app/routes/payment-matching.tsx",{
 "react":React,"react/jsx-runtime":jsxRuntime,"react-router":{useLoaderData:()=>({canPreviewStatement})},
 "../lib/use-ui-language":{useUiLanguage:()=>({t:value=>value})},"../lib/auth.server":auth,
 "../lib/payment-statement.server":server,"../lib/payment-statement":statement,
});
let html=renderToStaticMarkup(React.createElement(ui.default));
assert.match(html,/data-section-key="payment-statement-preview"/);assert.match(html,/data-field-key="payment-statement-csv"/);
assert.match(html,/does not record or settle payments/);assert.match(html,/Unmatched Receipts/);assert.match(html,/Pending Reassignment Reviews/);
canPreviewStatement=false;html=renderToStaticMarkup(React.createElement(ui.default));
assert.doesNotMatch(html,/payment-statement-preview/);assert.match(html,/Request Approved Payment Reassignment/);
for(const fixture of [f,denied,managed,large,api])fixture.sql.close();policySql.close();
console.log("PASS payment statement: 3 export shapes; bounded CSV/JSON; integer paisa; strict legacy and alpha references; arrow/text/phone review; ambiguity and archived ownership; duplicate references across pages; oldest-invoice preview; origin/RBAC/tenant/gateway gates; SELECT-only SQL; API routing; permission-hidden UI.");
