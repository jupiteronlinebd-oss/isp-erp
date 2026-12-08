#!/usr/bin/env node
// Real Worker fetch + PayBill routes, real vault/auth/verification and SQLite.
// Fixtures are synthetic; provider calls, financial writes and host I/O are denied.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

function load(file, imports={}, source=readFileSync(file,"utf8")) {
  const compiled=ts.transpileModule(source,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports={};
  Function("exports","require",compiled)(exports,name=>{
    assert.ok(Object.hasOwn(imports,name),"Unexpected dependency "+name);return imports[name];
  });
  return exports;
}
const deny=()=>{throw Error("Unexpected provider, financial or router operation")};
globalThis.fetch=deny;
const auth=load("app/lib/auth.server.ts");
const policy=load("app/lib/payment-tenant-policy.server.ts");
const vault=load("app/lib/payment-merchant-vault.server.ts");
const verification=load("app/lib/payment-provider-verification.server.ts");
const settlement=load("app/lib/payment-settlement.server.ts",{
  "./payment-invoice-accounting.server":load("app/lib/payment-invoice-accounting.server.ts"),
  "./auth.server":auth,"./payment-tenant-policy.server":policy,
  "./payment-settlement.constants":load("app/lib/payment-settlement.constants.ts"),
  "./customer-connection.server":{linkedCustomerRouter:async(db,id)=>db.prepare("SELECT branch_id,pop_id FROM customers WHERE id=?").bind(id).first()},
});
const commercial=load("app/lib/saas-paybill.server.ts",{"./payment-settlement.server":settlement});
const unmatched=load("app/lib/payment-unmatched-provider.server.ts",{
  "./payment-tenant-policy.server":policy,"./payment-settlement.server":settlement,
  "./payment-provider-verification.server":verification,
});
const common={"../lib/payment-tenant-policy.server":policy,"../lib/payment-merchant-vault.server":vault,
  "../lib/payment-settlement.server":settlement,"../lib/saas-paybill.server":commercial};
const query=load("app/routes/api.paybill-query.ts",common);
const payment=load("app/routes/api.paybill-payment.ts",{...common,
  "../lib/payment-provider-verification.server":verification,"../lib/payment-unmatched-provider.server":unmatched,
  "../lib/overview-failures.server":{noteOverviewFailure:async()=>{}},
});

let staffReads=0,dispatches=[];
const workerSource=readFileSync("workers/app.ts","utf8"),workerImports={};
for(const item of ts.createSourceFile("workers/app.ts",workerSource,ts.ScriptTarget.Latest,true).statements){
  if(ts.isImportDeclaration(item))workerImports[item.moduleSpecifier.text]=new Proxy({}, {get:()=>deny});
}
workerImports["../app/lib/auth.server"]={...auth,getStaffSession:async(...args)=>{staffReads++;return auth.getStaffSession(...args)}};
workerImports["../app/lib/installation-guard.server"]={installationGate:async()=>null};
workerImports["../app/lib/hardware-permissions"]=load("app/lib/hardware-permissions.ts");
workerImports["react-router"]={createRequestHandler:()=>async(request,context)=>{
  const path=new URL(request.url).pathname;
  dispatches.push({path,commercialOnly:context.commercialPaybillOnly});
  if(["/api/bkash-billquery","/api/nagad-billquery"].includes(path))return query.loader({request,context,params:{}});
  if(["/api/bkash-billpayment","/api/nagad-billpayment"].includes(path))return payment.action({request,context,params:{}});
  assert.fail("Unapproved path reached PayBill dispatcher: "+path);
}};
const worker=load("workers/app.ts",workerImports,workerSource.replaceAll("import.meta.env",'({MODE:"test",VITE_JUPITERBD_RELEASE_SHA:""})')).default;

const sql=new DatabaseSync(":memory:");
sql.exec(`
 CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider TEXT,branch_id INTEGER,pop_id INTEGER,environment TEXT,status TEXT,activation_at_ms INTEGER,expiry_at_ms INTEGER,account_name TEXT,encrypted_credentials TEXT,encryption_iv TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,phone TEXT,name TEXT,archived_at TEXT,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE legacy_client_codes(client_code TEXT,customer_id INTEGER);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT,billing_period TEXT,due_date TEXT,invoice_number TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT,transaction_id TEXT,reference TEXT);
 CREATE TABLE payment_gateway_scopes(provider TEXT,branch_id INTEGER,pop_id INTEGER,portal TEXT,enabled INTEGER);
 CREATE TABLE payment_gateway_extended_scopes(merchant_account_id INTEGER,tenant_id TEXT,portal_type TEXT,pop_id INTEGER,reseller_id INTEGER,is_enabled INTEGER);
 CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT,archived_at TEXT);
 CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status TEXT);
 INSERT INTO customers VALUES(7,'FIXTURE-7','fixture-user','01700000001','Fixture Customer',NULL,1,NULL);
 INSERT INTO invoices VALUES(10,7,525,'unpaid',NULL,'2026-12','2026-12-20','INV-FIXTURE');
 INSERT INTO payment_gateway_scopes VALUES('BKASH_PAYBILL',1,NULL,'customer',1),('NAGAD_PAYBILL',1,NULL,'customer',1);
`);
let reads=0;
function prepared(query,args=[]){
  assert.match(query,/^\s*SELECT\b/i,"Ingress fixture must never attempt a financial write");
  return {bind:(...values)=>prepared(query,values),first:async()=>{reads++;return sql.prepare(query).get(...args)??null},
    all:async()=>{reads++;return {results:sql.prepare(query).all(...args)}},run:deny};
}
const DB={prepare:prepared,batch:deny};
const origin="https://paybill.example.invalid",key="a".repeat(64),credentials={};
for(const [provider,id] of [["bkash",1],["nagad",2]]){
  const credential={apiKey:"fixture-key-"+provider,authorizationToken:"fixture-auth-"+provider,
    creditShortCode:"fixture-shortcode-"+provider,verificationMode:"inquiry"};
  credentials[provider]=credential;
  const box=await vault.encryptMerchant(credential,key,[provider.toUpperCase()+"_PAYBILL",1,null,"live","Fixture "+provider]);
  sql.prepare("INSERT INTO payment_merchant_accounts VALUES(?,?,1,NULL,'live','verified',?,NULL,?,?,?)")
    .run(id,provider.toUpperCase()+"_PAYBILL",Date.now()-10000,"Fixture "+provider,box.encrypted_credentials,box.encryption_iv);
}
const env={DB,CACHE:{get:async()=>null},PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_CREDENTIAL_ENCRYPTION_KEY:key,
  PAYBILL_QUERY_ORIGIN:origin,PAYBILL_QUERY_ENVIRONMENT:"live",PAYBILL_QUERY_AUTH_CONTRACT:"exact-header-and-api-key-v1",
  PAYBILL_PAYMENT_ORIGIN:origin,PAYBILL_PAYMENT_ENVIRONMENT:"live",PAYBILL_PAYMENT_AUTH_CONTRACT:"exact-header-v1",PAYBILL_PAYMENT_VERIFICATION_MODE:"inquiry"};
const snapshot=()=>JSON.stringify(sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(({name})=>[name,sql.prepare('SELECT * FROM "'+name+'"').all()]));
function request(provider="bkash",kind="query",options={}){
  const secret=credentials[provider],method=options.method??(kind==="query"?"GET":"POST");
  const path=options.path??"/api/"+provider+(kind==="query"?"-billquery":"-billpayment");
  const url=new URL(path,options.origin??origin);
  if(kind==="query")url.search=new URLSearchParams({apiKey:secret.apiKey,clientcode:"FIXTURE-7",...options.query});
  if(options.extraKey)url.searchParams.append("apiKey",secret.apiKey);
  const headers={Authorization:secret.authorizationToken,...(method!=="GET"&&method!=="HEAD"?{"Content-Type":"application/json",apiKey:secret.apiKey}:{}),...options.headers};
  if(options.noAuthorization)delete headers.Authorization;
  const payload={dateTime:"fixture",channel:"fixture",debitMSISDN:"01700000001",creditOrganizationName:"Fixture",
    creditShortCode:secret.creditShortCode,transaction_id:"FIXTURE-TX-001",transaction_status:"Completed",transactionType:"PayBill",
    amount:"525.00",currency:"BDT",client_code:"FIXTURE-7",...(provider==="nagad"?{transaction_reference:"fixture",remarks:"fixture"}:{}),...options.payload};
  return new Request(url,{method,headers,...(!["GET","HEAD"].includes(method)?{body:JSON.stringify(payload)}:{})});
}
async function call(provider="bkash",kind="query",options={},configured=env){
  staffReads=0;dispatches=[];reads=0;
  const response=await worker.fetch(request(provider,kind,options),configured,{waitUntil(){}});
  assert.equal(response.headers.get("X-Content-Type-Options"),"nosniff");
  return {response,body:await response.json(),staffReads,dispatches:[...dispatches],reads};
}
const before=snapshot();
for(const provider of ["bkash","nagad"]){
  const bill=await call(provider);
  assert.equal(bill.response.status,200);assert.equal(bill.body.ConsumerCode,"FIXTURE-7");assert.equal(bill.body.BillAmount,"525.00");
  assert.equal(bill.staffReads,0);assert.equal(bill.dispatches[0].commercialOnly,false);
  assert.equal(bill.response.headers.has("Location"),false);
  const notification=await call(provider,"payment");
  assert.equal(notification.response.status,503);assert.match(notification.body.Status_Msg,/inquiry unavailable/i);
  assert.equal(notification.staffReads,0,"Merchant traffic must not require a staff session");
  assert.equal(notification.dispatches[0].commercialOnly,false);
  assert.equal((await call(provider,"query",{headers:{Authorization:"wrong"}})).response.status,401);
  assert.equal((await call(provider,"query",{query:{apiKey:"wrong"}})).response.status,401);
  assert.equal((await call(provider,"query",{extraKey:true})).response.status,401);
  assert.equal((await call(provider,"payment",{headers:{Authorization:"wrong"}})).response.status,401);
  assert.equal((await call(provider,"payment",{payload:{creditShortCode:"wrong"}})).response.status,401);
  assert.equal((await call(provider,"payment",{payload:{currency:"USD"}})).response.status,400);
  for(const kind of ["query","payment"]){
    const prefix=kind==="query"?"PAYBILL_QUERY_":"PAYBILL_PAYMENT_";
    for(const changed of [{[prefix+"ORIGIN"]:undefined},{[prefix+"ORIGIN"]:"https://other.example.invalid"},
      {[prefix+"ENVIRONMENT"]:"invalid"},{[prefix+"AUTH_CONTRACT"]:"unapproved"},{PAYMENT_CREDENTIAL_ENCRYPTION_KEY:undefined}]){
      const denied=await call(provider,kind,{}, {...env,...changed});
      assert.equal(denied.response.status,401);assert.equal(denied.dispatches.length,0);assert.ok(denied.staffReads>0);
    }
    for(const options of [{noAuthorization:true},{origin:"http://paybill.example.invalid"},{method:kind==="query"?"POST":"GET"},{method:"PUT"},{method:"HEAD"}]){
      const denied=await call(provider,kind,options);
      assert.equal(denied.response.status,401);assert.equal(denied.dispatches.length,0);
    }
  }
}
for(const path of ["/api/merchant-payment/webhook","/api/bkashPaymentNotification","/api/payments/nagad/callback",
  "/api/bkash-billpayment/extra","/api/bkash-billpayment/","/api/bkash-billpayment.data","/api/BKASH-billpayment","/api/payments"]){
  const denied=await call("bkash","payment",{path});
  assert.equal(denied.response.status,401);assert.equal(denied.dispatches.length,0,path);
}
assert.equal((await payment.action({request:request("bkash","payment",{path:"/api/merchant-payment/webhook"}),context:{cloudflare:{env}}})).status,503);

// Actual handler gates still reject a disabled gateway, wrong customer scope,
// and absent policy even though transport ingress is correctly configured.
sql.exec("UPDATE payment_gateway_scopes SET enabled=0");
assert.equal((await call()).response.status,403);
sql.exec("UPDATE payment_gateway_scopes SET enabled=1; UPDATE customers SET branch_id=2");
assert.equal((await call()).response.status,404);
sql.exec("UPDATE customers SET branch_id=1");
assert.equal((await call("bkash","query",{}, {...env,PAYMENT_POLICY_MODE:undefined})).response.status,403);

// Existing commercial routing cannot become ordinary ISP routing by omitting
// its dedicated merchant or commerce binding, or selecting sandbox.
const saas={...env,SAAS_PAYBILL_MODE:"explicit-merchant-v1"};
let commercialReply=await call("bkash","query",{},saas);
assert.equal(commercialReply.response.status,403);assert.match(commercialReply.body.Status_Msg,/Dedicated commercial merchant/);
assert.equal(commercialReply.dispatches[0].commercialOnly,true);
commercialReply=await call("bkash","query",{}, {...saas,SAAS_PAYBILL_BKASH_MERCHANT_ID:"1"});
assert.equal(commercialReply.response.status,503);assert.match(commercialReply.body.Status_Msg,/Commercial merchant not admitted/);
assert.equal((await call("bkash","query",{}, {...saas,PAYBILL_QUERY_ENVIRONMENT:"sandbox"})).dispatches.length,0);
assert.equal(snapshot(),before,"Ingress or denied verification changed financial state");

// Verify the exact-header callback's additional API-key checks using the real
// encrypted merchant configuration. No valid callback is posted in this suite.
const callbackBox=await vault.encryptMerchant({...credentials.bkash,verificationMode:"callback"},key,["BKASH_PAYBILL",1,null,"live","Fixture bkash"]);
sql.prepare("UPDATE payment_merchant_accounts SET encrypted_credentials=?,encryption_iv=? WHERE id=1").run(callbackBox.encrypted_credentials,callbackBox.encryption_iv);
for(const headers of [{apiKey:"wrong"},{apiKey:"fixture-key-bkash","X-API-Key":"conflicting"}]){
  const rejected=await call("bkash","payment",{headers});
  assert.equal(rejected.response.status,401);assert.equal(rejected.staffReads,0);
}
sql.close();
console.log("PASS real Worker PayBill ingress: four exact configured routes; no staff session; real vault/token/API-key/scope/inquiry guards; wrong origins/contracts/methods rejected; generic/checkout routes closed; dedicated SaaS isolation; no financial writes.");
