import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHmac,webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import vm from "node:vm";
import ts from "typescript";
const compile=(file,resolve=()=>null,fetchMock=()=>{throw Error("Unexpected real network");})=>{
 const exports={};
 const source=readFileSync(file,"utf8"),result=ts.transpileModule(source,{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
 assert.equal(result.diagnostics.length,0,file);
 vm.runInNewContext(result.outputText,{exports,require:resolve,URL,Date,AbortSignal,Response,Request,TextEncoder,TextDecoder,crypto:webcrypto,fetch:fetchMock});
 return exports;
};
const status=compile("app/lib/invoice-delivery.ts"), wa=compile("app/lib/invoice-whatsapp.server.ts",()=>status);
const db=new DatabaseSync(":memory:");
db.exec(`
CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number TEXT,customer_id INT,amount REAL,due_date TEXT,status TEXT,archived_at TEXT,billing_run_id TEXT,created_at TEXT DEFAULT(datetime('now')));
CREATE TABLE customers(id INTEGER PRIMARY KEY,mobile_number TEXT,phone TEXT,archived_at TEXT);
CREATE TABLE activation_invoice_coverage(invoice_id INT,customer_id INT);
CREATE TABLE invoice_generation_runs(run_id TEXT,source TEXT);
CREATE TABLE customer_notification_consent(customer_id INTEGER PRIMARY KEY,whatsapp_opt_in INTEGER NOT NULL DEFAULT 0,sms_opt_in INTEGER NOT NULL DEFAULT 0,updated_at TEXT);
INSERT INTO customers VALUES(1,NULL,'01700000000',NULL),(2,'01800000000',NULL,NULL);
INSERT INTO invoices(id,invoice_number,customer_id,amount,status,billing_run_id) VALUES(98,'OLD',1,525,'unpaid','base');
INSERT INTO invoice_generation_runs VALUES('base','scheduled');
`);
db.exec(readFileSync("migrations/2026-11-27_invoice_whatsapp_delivery.sql","utf8"));
db.exec("INSERT INTO invoices(id,invoice_number,customer_id,amount,status,billing_run_id) VALUES(1,'DEMO-001',1,525,'unpaid','next'),(2,'DEMO-002',1,525,'unpaid','manual'),(3,'DEMO-003',2,525,'unpaid',NULL)");
db.exec("INSERT INTO invoice_generation_runs VALUES('next','scheduled'),('manual','manual'); INSERT INTO activation_invoice_coverage VALUES(3,2),(1,1);");
assert.deepEqual(db.prepare("SELECT invoice_id FROM invoice_whatsapp_delivery ORDER BY invoice_id").all().map(x=>x.invoice_id),[1,3]);
const adapter={prepare(sql){function ps(args){return {bind:(...args)=>ps(args),first:async()=>db.prepare(sql).get(...args)||null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}})};}return ps([]);}};
const config={accessToken:"synthetic-token",phoneNumberId:"123456789",graphVersion:"v25.0",appSecret:"synthetic-app-signing-secret",verifyToken:"synthetic-dedicated-verify-token",liveFrom:new Date(Date.now()-120000).toISOString().replace(/\.\d+Z$/,"Z")};
const env={DB:adapter,WHATSAPP_INVOICE_API:JSON.stringify(config)};
assert.equal((await wa.invoiceWhatsappPreference(adapter,1)).optedIn,false);
assert.equal(await wa.saveInvoiceWhatsappPreference(adapter,1,true),true);
assert.equal((await wa.invoiceWhatsappPreference(adapter,1)).optedIn,true);
assert.equal((await wa.invoiceWhatsappPreference(adapter,2)).optedIn,false);
assert.equal(db.prepare("SELECT whatsapp_opt_in FROM customer_notification_consent WHERE customer_id=1").get().whatsapp_opt_in,0);
const fixture={invoice_id:1,invoice_number:"DEMO-001",amount:525,due_date:"2026-12-20",phone:"01700000000",consent_phone:"8801700000000",created_at:new Date().toISOString().replace(/\.\d+Z$/,"Z"),invoice_current:1,customer_current:1,notes:"PRIVATE-NEVER-SEND",last_error:"INTERNAL-NEVER-SEND"};
let sends=0;
const call=async(endpoint,options)=>{
 sends++;assert.equal(endpoint,"https://graph.facebook.com/v25.0/123456789/messages");
 const body=JSON.parse(options.body);
 assert.equal(body.to,"8801700000000");
 assert.equal(body.template.name,"jupiterbd_invoice_ready");
 assert.equal(body.template.components[0].parameters[3].text,"https://erp.jupiterbd.net/client/login");
 assert.doesNotMatch(options.body,/PRIVATE|INTERNAL|synthetic-token/);
 return Response.json({messages:[{id:"wamid.fixture-delivery"}]});
};
for(const [params,reason] of [[{consent_phone:null},"no_consent"],[{phone:"01900000000"},"no_consent"],[{invoice_current:0},"unavailable_invoice"],[{created_at:"2025-01-01 00:00:00"},"before_activation"]])assert.equal((await wa.sendInvoiceWhatsapp(env,{...fixture,...params},call)).reason,reason);
assert.equal((await wa.sendInvoiceWhatsapp({DB:adapter},fixture,call)).reason,"provider_setup");
for(const [raw,expected] of [["01700000000","8801700000000"],["+880 1700-000000","8801700000000"],["(017) 0000-0000","8801700000000"],[" 017.0000.0000 ","8801700000000"],["8801700000000","8801700000000"],["01800000000","8801800000000"],["01900000000","8801900000000"],["01300000000","8801300000000"],["01200000000",null],["01700000000 ext",null],["call 01700000000",null],["01700/000000",null],["01700\n000000",null],["01700+000000",null],["01700000000,01800000000",null],["01700000000#",null],[["01700000000"],null],[8801700000000,null],[null,null],[{},null],["",null],["+++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++",null]])assert.equal(wa.invoiceWhatsappPhone(raw),expected);
for(const phone of ["call 01700000000","01700000000 ext","01700/000000","01700+000000"]){
 assert.equal((await wa.sendInvoiceWhatsapp(env,{...fixture,phone},call)).reason,"missing_phone");
}
// Calendar-invalid activation and invoice dates must never authorize delivery.
for(const liveFrom of ["2026-02-29T00:00:00Z","2026-02-30T00:00:00Z","2026-04-31T00:00:00Z","2026-11-28T24:00:00Z"]){
 assert.equal(wa.parseInvoiceWhatsappConfig(JSON.stringify({...config,liveFrom})),null);
 assert.equal((await wa.sendInvoiceWhatsapp({...env,WHATSAPP_INVOICE_API:JSON.stringify({...config,liveFrom})},fixture,call)).reason,"provider_setup");
}
for(const created_at of ["2026-02-30 00:00:00","2026-11-28T24:00:00Z",new Date(Date.now()+60000).toISOString(),null,42,""]){
 assert.equal((await wa.sendInvoiceWhatsapp(env,{...fixture,created_at},call)).reason,"before_activation");
}
assert.equal(wa.parseInvoiceWhatsappConfig(JSON.stringify({...config,liveFrom:"2024-02-29T00:00:00Z"})).liveFromMs,Date.parse("2024-02-29T00:00:00Z"));
assert.equal(sends,0);
assert.equal((await wa.sendInvoiceWhatsapp(env,fixture,call)).status,"sent");assert.equal(sends,1);
assert.equal((await wa.sendInvoiceWhatsapp(env,fixture,async()=>new Response(null,{status:500}))).status,"unknown");
for(const status of [300,301,302,303,307,308,408,409,425,500,502,503,504]){
 let calls=0;
 const result=await wa.sendInvoiceWhatsapp(env,fixture,async(endpoint,options)=>{
  calls++;assert.equal(options.redirect,"error");assert.equal(options.method,"POST");
  assert.equal(options.signal.aborted,false);
  assert.equal(endpoint,"https://graph.facebook.com/v25.0/123456789/messages");
  return new Response(null,{status});
 });
 assert.equal(calls,1);assert.equal(result.status,"unknown");assert.equal(result.reason,"uncertain");
}
let redirectedCalls=0;
const redirected=await wa.sendInvoiceWhatsapp(env,fixture,async()=>{
 redirectedCalls++;return {redirected:true,status:200,ok:true,json:()=>{throw Error("Redirect body must not be trusted");}};
});
assert.equal(redirectedCalls,1);assert.equal(redirected.status,"unknown");
const refused=await wa.sendInvoiceWhatsapp(env,fixture,async()=>{throw Error("Redirect refused");});
assert.equal(refused.status,"unknown");

assert.equal((await wa.sendInvoiceWhatsapp(env,fixture,async()=>new Response(null,{status:400}))).reason,"provider_template");
for(const messages of [null,{},{"0":{id:"wamid.fixture-delivery"}},[],[null],[{id:1}],[{id:"wamid.fixture-delivery"},{id:"wamid.other"}]]){
 const result=await wa.sendInvoiceWhatsapp(env,fixture,async()=>Response.json({messages}));
 assert.equal(result.status,"unknown");assert.equal(result.providerId,undefined);
}
// An error envelope contradicts a successful receipt, even with a valid-looking ID.
for(const error of [null,false,0,"",{}, {code:190},[]]){
 const result=await wa.sendInvoiceWhatsapp(env,fixture,async()=>Response.json({messages:[{id:"wamid.fixture-delivery"}],error}));
 assert.equal(result.status,"unknown");assert.equal(result.providerId,undefined);
}
for(const code of [true,[190],["190"]," 190","1.9e2","0xbe",190.1]){
 const result=await wa.sendInvoiceWhatsapp(env,fixture,async()=>Response.json({error:{code}},{status:400}));
 assert.equal(result.reason,"provider_template");assert.equal(result.providerCode,null);
}
for(const code of [190,"190"]){
 const result=await wa.sendInvoiceWhatsapp(env,fixture,async()=>Response.json({error:{code}},{status:400}));
 assert.equal(result.reason,"provider_auth");assert.equal(result.providerCode,190);
}
assert.equal(await wa.saveInvoiceWhatsappPreference(adapter,1,false),true);
assert.equal((await wa.invoiceWhatsappPreference(adapter,1)).optedIn,false);
const url="https://erp.example.invalid/api/whatsapp/invoice-webhook";
assert.equal(await (await wa.invoiceWhatsappWebhook(new Request(url+"?hub.mode=subscribe&hub.challenge=42&hub.verify_token="+config.verifyToken),env)).text(),"42");
assert.equal((await wa.invoiceWhatsappWebhook(new Request(url,{method:"POST",body:"{}"}),env)).status,403);
db.exec("UPDATE invoice_whatsapp_delivery SET status='sent',provider_message_id='wamid.fixture-delivery' WHERE invoice_id=1");
const at=Math.floor(Date.now()/1000);
const webhook=async(state,timestamp,phone=config.phoneNumberId)=>{
 const body=JSON.stringify({object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{metadata:{phone_number_id:phone},statuses:[{id:"wamid.fixture-delivery",status:state,timestamp,errors:[{message:"PRIVATE ERROR"}]}]}}]}]});
 return wa.invoiceWhatsappWebhook(new Request(url,{method:"POST",body,headers:{"x-hub-signature-256":"sha256="+createHmac("sha256",config.appSecret).update(body).digest("hex")}}),env);
};
assert.equal((await webhook("failed",at,"999999999")).status,204);
assert.equal(db.prepare("SELECT status FROM invoice_whatsapp_delivery WHERE invoice_id=1").get().status,"sent");
for(const phone of [[config.phoneNumberId],Number(config.phoneNumberId),{value:config.phoneNumberId}]){
 assert.equal((await webhook("failed",at,phone)).status,204);
 assert.equal(db.prepare("SELECT status FROM invoice_whatsapp_delivery WHERE invoice_id=1").get().status,"sent");
}
for(const timestamp of [[at],[String(at)],String(at)+".0",String(at)+"e0"," "+at,at+3600]){
 assert.equal((await webhook("failed",timestamp)).status,204);
 assert.equal(db.prepare("SELECT status FROM invoice_whatsapp_delivery WHERE invoice_id=1").get().status,"sent");
}
assert.equal((await webhook("failed",String(at))).status,204);
assert.equal(db.prepare("SELECT reason FROM invoice_whatsapp_delivery WHERE invoice_id=1").get().reason,"delivery_failed");
assert.equal((await webhook("sent",at-1)).status,204);
assert.equal(db.prepare("SELECT status FROM invoice_whatsapp_delivery WHERE invoice_id=1").get().status,"failed");
await webhook("delivered",at+1);await webhook("read",at+2);await webhook("failed",at+3);
assert.equal(db.prepare("SELECT status FROM invoice_whatsapp_delivery WHERE invoice_id=1").get().status,"read");
// Provider ID collision must not stop the queue, overwrite the prior receipt or retry.
db.exec("UPDATE invoice_whatsapp_delivery SET status='skipped' WHERE invoice_id=3");
assert.equal(await wa.saveInvoiceWhatsappPreference(adapter,1,true),true);
db.exec("INSERT INTO invoices(id,invoice_number,customer_id,amount,status) VALUES(4,'DEMO-004',1,525,'unpaid'),(5,'DEMO-005',1,525,'unpaid'),(6,'DEMO-006',1,525,'unpaid'); INSERT INTO activation_invoice_coverage VALUES(4,1),(5,1),(6,1);");
let queueCalls=0;
const queueWa=compile("app/lib/invoice-whatsapp.server.ts",()=>status,async()=>{
 const id=["wamid.fixture-delivery","wamid.fixture-new","wamid.fixture-new"][queueCalls++];
 assert.ok(id,"Unexpected duplicate send");
 return Response.json({messages:[{id}]});
});
await queueWa.dispatchInvoiceWhatsapp(env);
assert.equal(queueCalls,3);
const delivery=id=>db.prepare("SELECT status,reason,provider_message_id FROM invoice_whatsapp_delivery WHERE invoice_id=?").get(id);
assert.equal(delivery(1).status,"read");
assert.equal(delivery(1).provider_message_id,"wamid.fixture-delivery");
for(const id of [4,6]){
 assert.equal(delivery(id).status,"unknown");
 assert.equal(delivery(id).reason,"uncertain");
 assert.equal(delivery(id).provider_message_id,null);
}
assert.equal(delivery(5).status,"sent");
assert.equal(delivery(5).provider_message_id,"wamid.fixture-new");
await queueWa.dispatchInvoiceWhatsapp(env);
assert.equal(queueCalls,3);
for(const f of ["app/routes/billing.tsx","app/routes/client-portal.tsx","workers/app.ts"]){
 const ast=ts.createSourceFile(f,readFileSync(f,"utf8"),ts.ScriptTarget.Latest,true,f.endsWith("tsx")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 assert.equal(ast.parseDiagnostics.length,0);
}
console.log("PASS: no backfill or manual enqueue, opt-in/off scoped and phone-bound, private fields excluded, signed and out-of-order delivery tracking, safe reason codes.");
