import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function read(p) { return readFileSync(p,"utf8"); }
function load(p,ctx={}) {
  const transpiled=ts.transpileModule(read(p),{reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual(transpiled.diagnostics,[]);
  const exports={};
  runInNewContext(transpiled.outputText,{exports,URL,AbortSignal,...ctx});
  return exports;
}
const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT, phone TEXT, mobile_number TEXT, email TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY, customer_id INTEGER, invoice_number TEXT,amount REAL,due_date TEXT,billing_run_id TEXT);
CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY, invoice_id INTEGER, channel TEXT, attempts INTEGER DEFAULT 0,status TEXT DEFAULT 'queued',updated_at TEXT DEFAULT (datetime('now')),next_attempt_at TEXT,last_error TEXT);
INSERT INTO customers VALUES(1,'Sample','01700000000',NULL,'fixture@example.invalid');
INSERT INTO invoices VALUES(1,1,'FIXTURE',50,NULL,'fixture');`);
const key="sms_module_enabled";
const setting=(k,v)=>sql.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(k,v);
let calls=[], flipAfterConfig=false;
const db={prepare(q){
  const st=sql.prepare(q);let args=[];
  return {bind(...a){args=a;return this},async first(){return st.get(...args)??null},async all(){
    const results=st.all(...args);
    if(flipAfterConfig&&q.includes("key IN"))setting(key,"0");
    return {results};
  },async run(){return {meta:st.run(...args)}}};
}};
const {sendSms,isSmsModuleEnabled}=load("app/lib/sms.ts",{fetch:async (...args)=>{calls.push(args);return {ok:true,status:200}}});
const send=()=>sendSms(db,"01700000000","fixture");
assert.equal(await isSmsModuleEnabled(db),false);
setting("sms_api_url","https://fixture.invalid/gateway");
setting("sms_api_key","fixture-secret");
setting("sms_sender_id","FIXTURE");
for(const mode of ["0","true"," 1","2",null]){
 setting(key,mode);
 assert.equal((await send()).skipped,true);
}
assert.equal((await sendSms({prepare(){throw Error("unready D1")}},"01700000000","fixture")).skipped,true);
assert.equal(calls.length,0);
assert.equal(sql.prepare("SELECT count(*) AS n FROM system_logs").get().n,0);
setting(key,"1");
setting("sms_api_url","http://fixture.invalid/gateway");
assert.equal((await send()).success,false);
assert.equal(calls.length,0);
setting("sms_api_url","https://fixture.invalid/gateway");
flipAfterConfig=true;
assert.equal((await send()).skipped,true);
assert.equal(calls.length,0);
flipAfterConfig=false;
setting(key,"1");
assert.equal((await send()).success,true);
assert.equal(calls.length,1);
assert.equal(calls[0][1].redirect,"error");
assert.equal(JSON.parse(calls[0][1].body).to,"8801700000000");
const log=sql.prepare("SELECT message FROM system_logs").get().message;
assert.ok(log.endsWith("***0000")&&!log.includes("01700000000")&&!log.includes("fixture-secret"));

// Execute the actual SQL from the existing monthly billing producer and cron worker.
const monthly=read("app/lib/monthly-billing.server.ts");
const auto=monthly.match(/INSERT OR IGNORE INTO invoice_notification_queue \(invoice_id, channel\)\s+SELECT i.id, 'sms'[\s\S]*?(?=`\)\.bind)/)?.[0];
assert.ok(auto);
const dispatch=read("workers/app.ts");
const select=dispatch.match(/SELECT q\.id,q\.invoice_id,q\.channel,q\.attempts[\s\S]*?(?=`\)\.bind\(smsAllowed\?1:0,limit\))/)?.[0];
const claim=dispatch.match(/UPDATE invoice_notification_queue SET status='sending',attempts=attempts\+1[\s\S]*?(?=`\))/)?.[0];
assert.ok(select&&claim);
setting(key,"0");
assert.equal(sql.prepare(auto).run("fixture",1).changes,0);
setting(key,"1");
assert.equal(sql.prepare(auto).run("fixture",1).changes,1);
sql.exec("INSERT INTO invoice_notification_queue(invoice_id, channel) VALUES(1, 'email')");
const sms=sql.prepare(select).all(1,25).find(r=>r.channel==="sms");
assert.ok(sms);
setting(key,"0");
assert.deepEqual(sql.prepare(select).all(1,25).map(x=>x.channel),["email"]);
assert.equal(sql.prepare(claim).run(sms.id,sms.status,sms.attempts,sms.updated_at,1).changes,0);
assert.equal(sql.prepare("SELECT attempts FROM invoice_notification_queue WHERE channel='sms'").get().attempts,0);
console.log("PASS: strict persisted ON, OFF/unknown/DB failure/final-check race block provider fetch, HTTPS only, masked logs, automatic queue SQL gates preserve email.");

// Exercise the actual monthly invoice generator with trusted installation bindings.
// Retain the invoice/email statements and audit of the original request.
const monthlyGenerator=load("app/lib/monthly-billing.server.ts",{crypto:{randomUUID:()=>"fixture-run"}});
const monthInput={period:"2026-11",dueDate:"2026-11-10",initiatedBy:1,initiatedByName:"Fixture",initiatedByEmail:"fixture@example.invalid",source:"manual",notifySms:true,notifyEmail:true,generationMode:"monthly_fixed_date",fixedBillingDay:1,dueDay:10,asOfDate:"2026-11-01"};
for(const [policy,allowed] of [
  [undefined,false],[{},false],
  [{PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-b",PAYMENT_POLICY_DB:{}},false],
  [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_TENANT_ID:"tenant-b"},false],
  [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_DB:{}},false],
  [{PAYMENT_POLICY_MODE:"unknown"},false],[{PAYMENT_POLICY_MODE:"owner_standalone"},true],
]){
  let writes=[];
  const generatorDb={prepare(query){return {query,args:[],bind(...args){this.args=args;return this;},async first(){return {total_amount:50,sms_queued:0,email_queued:0};}}},async batch(statements){writes=statements;return statements.map(()=>({meta:{changes:1}}));}};
  await monthlyGenerator.generateMonthlyInvoices(generatorDb,monthInput,policy);
  assert.equal(writes.length,4);
  assert.match(writes[0].query,/INSERT OR IGNORE INTO invoices/);
  assert.deepEqual(writes[1].args,["fixture-run",allowed?1:0]);
  assert.deepEqual(writes[2].args,["fixture-run",1]);
  assert.equal(writes[3].args.at(-2),1);
  // The SQL itself still checks the persisted master flag at write time.
  const fixtureDb=new DatabaseSync(":memory:");
  try{
    fixtureDb.exec("CREATE TABLE settings(key TEXT,value TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,phone TEXT,email TEXT); CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,billing_run_id TEXT); CREATE TABLE invoice_notification_queue(invoice_id INTEGER,channel TEXT,UNIQUE(invoice_id,channel)); INSERT INTO customers VALUES(1,'01700000000','fixture@example.invalid'); INSERT INTO invoices VALUES(1,1,'fixture-run'); INSERT INTO settings VALUES('sms_module_enabled','1');");
    assert.equal(fixtureDb.prepare(writes[1].query).run(...writes[1].args).changes,allowed?1:0);
    assert.equal(fixtureDb.prepare(writes[2].query).run(...writes[2].args).changes,1);
    fixtureDb.exec("DELETE FROM invoice_notification_queue WHERE channel='sms'; UPDATE settings SET value='0';");
    assert.equal(fixtureDb.prepare(writes[1].query).run(...writes[1].args).changes,0);
  }finally{fixtureDb.close();}
}
assert.match(read("app/routes/api.billing-runs.tsx"),/}, env as Env & AuthEnv\);/);
assert.match(monthly,/asOfDate:[^\n]+\n  }, policy\);/);
assert.match(dispatch,/runScheduledMonthlyBilling\(env\.DB, new Date\(event\.scheduledTime\), env as Env & AuthEnv\)/);
console.log("PASS: monthly SMS producer respects the installation policy and persisted OFF at insertion; invoice generation, email and requested audit retained.");

// Execute the real queue selection, claim and quarantine SQL using SQLite.
setting(key,"1");
const quarantine=dispatch.match(/UPDATE invoice_notification_queue SET status='failed',last_error='SMS delivery uncertain; manual review required'[\s\S]*?(?=`\)\.run\(\))/)?.[0];
assert.ok(quarantine);
sql.exec(`INSERT INTO invoice_notification_queue(id,invoice_id,channel,attempts,status,updated_at,next_attempt_at) VALUES
 (10,1,'sms',1,'sending',datetime('now','-31 minutes'),NULL),
 (11,1,'sms',1,'failed',datetime('now','-31 minutes'),datetime('now','-1 minute')),
 (12,1,'sms',1,'queued',datetime('now','-31 minutes'),NULL),
 (13,1,'email',1,'sending',datetime('now','-31 minutes'),NULL),
 (14,1,'email',1,'failed',datetime('now','-31 minutes'),datetime('now','-1 minute')),
 (15,1,'sms',0,'queued',datetime('now'),NULL),
 (16,1,'sms',0,'queued',datetime('now'),datetime('now','+1 hour')),
 (17,1,'sms',1,'sending',datetime('now'),NULL)`);
let eligible=sql.prepare(select).all(1,25).map(r=>r.id);
for(const id of [10,11,12,16,17])assert.ok(!eligible.includes(id));
for(const id of [13,14,15])assert.ok(eligible.includes(id));
const claimById=(id,allowed=1)=>{const r=sql.prepare("SELECT * FROM invoice_notification_queue WHERE id=?").get(id);return sql.prepare(claim).run(r.id,r.status,r.attempts,r.updated_at,allowed).changes;};
assert.ok(sql.prepare(select).all(0,25).every(r=>r.channel==="email"));
assert.ok(sql.prepare(select).all(0,25).some(r=>r.id===13));
assert.equal(claimById(15,0),0);
assert.equal(sql.prepare("SELECT attempts FROM invoice_notification_queue WHERE id=15").get().attempts,0);
for(const id of [10,11,12,16,17])assert.equal(claimById(id),0);
assert.equal(sql.prepare(quarantine).run().changes,1);
assert.deepEqual({...sql.prepare("SELECT status,last_error,next_attempt_at FROM invoice_notification_queue WHERE id=10").get()},{status:"failed",last_error:"SMS delivery uncertain; manual review required",next_attempt_at:null});
assert.equal(sql.prepare(quarantine).run().changes,0);
assert.equal(claimById(10),0);
assert.equal(claimById(13),1);
assert.equal(claimById(14),1);
assert.equal(claimById(15),1);
assert.equal(claimById(15),0);
assert.match(dispatch,/const retryAt=row\.channel!=="sms"&&status==="failed"&&attempts<4/);
console.log("PASS: ambiguous/stale/failed SMS cannot automatically replay; fresh SMS atomic claim and existing email recovery preserved.");

// Execute the actual dispatch entry point against every installation policy.
// No live provider or database is used. Managed/unknown policies must neither
// quarantine SMS nor select/claim SMS rows, while still selecting email.
const dispatchSource=dispatch.slice(dispatch.indexOf("async function dispatchInvoiceNotificationQueue("),dispatch.indexOf("\nexport default {",dispatch.indexOf("async function dispatchInvoiceNotificationQueue(")));
assert.ok(dispatchSource.length>100);
const dispatchJs=ts.transpileModule(dispatchSource+"\nexports.dispatch=dispatchInvoiceNotificationQueue;",{reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
assert.deepEqual(dispatchJs.diagnostics,[]);
const dispatchExports={};
runInNewContext(dispatchJs.outputText,{exports:dispatchExports,URL,sendSms:()=>{throw Error("Unexpected SMS provider");},sendMonthlyBillingEmail:()=>{throw Error("Unexpected email provider");}});
for(const [policy,allowed] of [
 [{},false],
 [{PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-b",PAYMENT_POLICY_DB:{}},false],
 [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_TENANT_ID:"tenant-b"},false],
 [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_DB:{}},false],
 [{PAYMENT_POLICY_MODE:"unknown"},false],
 [{PAYMENT_POLICY_MODE:"owner_standalone"},true],
]){
 const operations=[];
 const testDb={prepare(query){
  const op={query,args:[]};operations.push(op);
  return {bind(...args){op.args=args;return this;},async run(){return {meta:{changes:0}};},async all(){return {results:[]};}};
 }};
 await dispatchExports.dispatch({DB:testDb,...policy},25);
 assert.equal(operations.length,allowed?2:1);
 assert.equal(operations.some(o=>o.query.includes("SMS delivery uncertain")),allowed);
 assert.deepEqual(operations.at(-1).args,[allowed?1:0,25]);
}
console.log("PASS: background SMS installation boundary: managed, missing and contradictory policies skip SMS quarantine, selection and claims; email selection preserved.");

// Regression: the browser-facing template helper cannot resolve a server-only vault.
const sharedSms=read("app/lib/sms.ts"), vaultSms=read("app/lib/sms-vault.server.ts");
assert.doesNotMatch(sharedSms,/payment-merchant-vault|sms-vault\.server|export\s+async\s+function\s+(?:saveSmsGatewayCredentials|revealSmsGatewayCredentials|sendSmsViaVault|smsGatewayConfigured)\b/);
assert.match(vaultSms,/from "\.\/payment-merchant-vault\.server"/);
for(const name of ["saveSmsGatewayCredentials","revealSmsGatewayCredentials","sendSmsViaVault","smsGatewayConfigured"])assert.ok(vaultSms.includes("export async function "+name+"("));
const shared=load("app/lib/sms.ts",{fetch:()=>{throw Error("Template rendering must not send")}});
assert.equal(shared.renderSmsTemplate("Hello {{name}}",{name:"Sample"}).message,"Hello Sample");
assert.equal(shared.renderSmsTemplate("^".repeat(81),{}).parts,2);
assert.equal(shared.renderSmsTemplate("অ".repeat(71),{}).parts,2);
assert.throws(()=>shared.renderSmsTemplate("{{missing}}",{}),/Missing SMS template variable/);
console.log("PASS: SMS client template helper is isolated from credential vault and dispatch exports");

// Exercise the actual SMS route with synthetic credentials. The vault stub
// records only the call; a provider fetch must never be reachable on save.
const routeSource=read("app/routes/api.sms-send.tsx");
let actor={staffId:7,role:"admin",permissions:["roles.manage"]},passwordOK=true,enabled=true,admitted=true,claimOK=true,revoked=false,saved=[],reads=0;
const auth={getStaffSession:async()=>{reads++;return revoked&&reads>1?null:actor;},hasPermission:(a,p)=>a.permissions.includes(p),isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin,verifyPassword:async()=>passwordOK};
const routeDb={prepare(q){return {bind(){return this;},async run(){assert.match(q,/sms-reauth/);return {success:claimOK,meta:{changes:admitted?1:0}};},async first(){assert.match(q,/staff_auth/);return {password_hash:"fixture",password_salt:"fixture",iterations:100000};}}}};
const route=load("app/routes/api.sms-send.tsx",{Response,Request,require:n=>{
 if(n.endsWith("/auth.server"))return auth;
 if(n.endsWith("/sms"))return {...shared,isSmsModuleEnabled:async()=>enabled};
 if(n.endsWith("/sms-vault.server"))return {saveSmsGatewayCredentials:async(ctx,p,c,id)=>{saved.push({tenant:ctx.tenantId,p,c,id});},revealSmsGatewayCredentials:async()=>{throw Error("Unexpected reveal");},sendSmsViaVault:async()=>{throw Error("Unexpected send");}};
 return {};
}});
const routeEnv={DB:routeDb,PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:"ab".repeat(32)};
const credentialBody={action:"save_gateway",provider:"twilio",password:"fixture-password",credentials:{apiKey:"fixture-secret",senderId:"FIXTURE",accountSid:"fixture-account"}};
async function saveRequest(overrides={},envOverride={},origin="https://fixture.invalid"){
 reads=0;
 return route.action({context:{cloudflare:{env:{...routeEnv,...envOverride}}},request:new Request("https://fixture.invalid/api/sms-send",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify({...credentialBody,...overrides})})});
}
assert.equal((await saveRequest({},{},"https://other.invalid")).status,403);
assert.equal((await saveRequest({},{PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"other"})).status,403);
enabled=false;assert.equal((await saveRequest()).status,403);enabled=true;
actor={staffId:7,role:"manager",permissions:["roles.manage"]};assert.equal((await saveRequest()).status,403);
actor={staffId:7,role:"admin",permissions:[]};assert.equal((await saveRequest()).status,403);
actor={staffId:7,role:"admin",permissions:["roles.manage"]};
assert.equal((await saveRequest({credentials:{apiKey:1}})).status,400);
assert.equal((await saveRequest({credentials:{apiKey:"fixture-secret"}})).status,400);
assert.equal((await saveRequest({credentials:{...credentialBody.credentials,endpoint:"https://fixture.invalid"}})).status,400);
assert.equal((await saveRequest({provider:"vonage"})).status,400);
assert.equal((await saveRequest({provider:"meta_whatsapp_cloud",credentials:{apiKey:" "}})).status,400);
for(const provider of Object.keys(shared.SMS_GATEWAY_PRESETS)){
 const fields=Array.from(shared.smsGatewayCredentialFields(provider));
 assert.ok(fields.includes("apiKey")&&new Set(fields).size===fields.length);
}
assert.deepEqual(Array.from(shared.smsGatewayCredentialFields("twilio")),["apiKey","accountSid","senderId"]);
assert.deepEqual(Array.from(shared.smsGatewayCredentialFields("vonage")),["apiKey","apiSecret","senderId"]);
assert.deepEqual(Array.from(shared.smsGatewayCredentialFields("meta_whatsapp_cloud")),["apiKey"]);
assert.deepEqual(Array.from(shared.smsGatewayCredentialFields("telegram_bot")),["apiKey","chatId"]);
assert.deepEqual(Array.from(shared.smsGatewayCredentialFields("viber")),["apiKey","receiverId","senderId"]);
assert.equal((await saveRequest({password:""})).status,400);
passwordOK=false;assert.equal((await saveRequest()).status,403);passwordOK=true;
admitted=false;assert.equal((await saveRequest()).status,429);admitted=true;
claimOK=false;assert.equal((await saveRequest()).status,503);claimOK=true;
revoked=true;assert.equal((await saveRequest()).status,403);revoked=false;
assert.equal(saved.length,0);
const saveResponse=await saveRequest({tenant_id:"untrusted",live_enabled:"1"});
assert.equal(saveResponse.status,200);
assert.deepEqual(await saveResponse.json(),{success:true,provider:"twilio",configured:true});
assert.equal(saved.length,1);assert.equal(saved[0].tenant,"owner_standalone");assert.equal(saved[0].id,7);
assert.equal(saved[0].c.apiKey,"fixture-secret");
assert.match(routeSource,/await saveSmsGatewayCredentials\(selected.ctx,selected.provider,credentialsToSave,actor.staffId\)/);
console.log("PASS: SMS gateway save requires isolated installation, administrator permission, current password, atomic quota and current session; no secret response or provider call.");

// UI wiring must use the existing reauthenticated endpoint, never a separate vault write.
const smsUi=read("app/routes/module-placeholder.tsx");
const saveUi=smsUi.slice(smsUi.indexOf(" const saveGateway=async"),smsUi.indexOf(" const loadLogs=async"));
assert.match(saveUi,/event\.preventDefault\(\)/);
assert.match(smsUi,/const credentialFields=smsGatewayCredentialFields\(provider\)/);
assert.match(saveUi,/form\.reset\(\);setBusy\(true\)/);
assert.match(saveUi,/fetch\("\/api\/sms-send"/);
assert.match(saveUi,/action:"save_gateway",provider,password:currentPassword,credentials/);
assert.match(saveUi,/result\.provider!==provider\|\|result\.configured!==true/);
assert.match(saveUi,/revalidator\.revalidate\(\)/);
assert.match(smsUi,/\{vaultAvailable\?<form method="post" key=\{provider\} onSubmit=/);
assert.match(smsUi,/name="current_password" type="password"/);
assert.match(smsUi,/enabled&&manage\?<SmsMessagingPanel/);
assert.doesNotMatch(smsUi,/import\s*\{[^}]*saveSmsGatewayCredentials/);
console.log("PASS: SMS credential UI uses the existing reauthenticated API, clears form fields, refreshes metadata and remains hidden without vault access.");

// Exercise the actual read-only review loader and its SQL against SQLite.
sql.exec(`INSERT INTO invoice_notification_queue(id,invoice_id,channel,attempts,status,updated_at,last_error) VALUES
 (18,1,'sms',1,'sending',datetime('now','-31 minutes'),'fixture-sensitive-detail'),
 (19,1,'sms',1,'not_configured',datetime('now'),'fixture-sensitive-detail'),
 (20,1,'sms',1,'sent',datetime('now'),NULL),
 (21,1,'email',1,'failed',datetime('now'),'fixture-sensitive-detail')`);
let logReads=0,turnOffDuringRead=false;
const reviewDb={prepare(q){
 logReads++;
 if(q.includes("FROM system_logs"))return {bind(){return this},async all(){return {results:[]}}};
 const stmt=db.prepare(q);
 return {bind(...args){stmt.bind(...args);return this},async all(){
  const result=await stmt.all();
  if(turnOffDuringRead)setting(key,"0");
  return result;
 }};
}};
const reviewRoute=load("app/routes/api.sms-logs.tsx",{Response,Request,URL,require:n=>{
 if(n.endsWith("/auth.server"))return {getStaffSession:async()=>actor,hasPermission:(a,p)=>a.permissions.includes(p)};
 if(n.endsWith("/sms"))return {isSmsModuleEnabled:async()=>isSmsModuleEnabled(db)};
 throw Error("Unexpected review dependency");
}});
const getReview=(envOverride={},query="")=>reviewRoute.loader({context:{cloudflare:{env:{DB:reviewDb,PAYMENT_POLICY_MODE:"owner_standalone",...envOverride}}},request:new Request("https://fixture.invalid/api/sms-logs"+query)});
actor=null;assert.equal((await getReview()).status,401);
actor={staffId:7,role:"manager",permissions:["roles.manage"]};assert.equal((await getReview()).status,403);
actor={staffId:7,role:"admin",permissions:[]};assert.equal((await getReview()).status,403);
actor={staffId:7,role:"admin",permissions:["roles.manage"]};
assert.equal((await getReview({PAYMENT_POLICY_MODE:"central_managed"})).status,403);
assert.equal((await getReview({PAYMENT_POLICY_TENANT_ID:"other"})).status,403);
assert.equal((await getReview({PAYMENT_POLICY_DB:{}})).status,403);
setting(key,"0");assert.equal((await getReview()).status,403);
assert.equal(logReads,0);
setting(key,"1");
const reviewResponse=await getReview();
assert.equal(reviewResponse.status,200);
assert.equal(reviewResponse.headers.get("Cache-Control"),"no-store");
const review=await reviewResponse.json();
assert.deepEqual(review.manual_review.map(r=>r.queue_id).sort((a,b)=>a-b),[10,11,18,19]);
assert.equal(review.manual_review.find(r=>r.queue_id===18).review_reason,"interrupted");
assert.equal(review.manual_review.find(r=>r.queue_id===19).review_reason,"configuration_required");
assert.equal(review.manual_review.find(r=>r.queue_id===10).review_reason,"delivery_unconfirmed");
assert.ok(review.manual_review.every(r=>Object.keys(r).sort().join(",")==="attempts,invoice_id,queue_id,review_reason,status,updated_at"));
assert.ok(!JSON.stringify(review).includes("fixture-sensitive-detail"));
assert.equal((await (await getReview({},"?limit=1")).json()).manual_review.length,1);
turnOffDuringRead=true;assert.equal((await getReview()).status,403);
turnOffDuringRead=false;setting(key,"1");
assert.equal(sql.prepare("SELECT status FROM invoice_notification_queue WHERE id=18").get().status,"sending");
console.log("PASS: read-only SMS reconciliation metadata excludes other channels, secrets, fresh and completed sends; isolated admin, limit and OFF-race gates.");


// Manual review is displayed in the existing Delivery Logs tab, with no resend action.
const reviewUi=smsUi.slice(smsUi.indexOf('tab==="Delivery Logs"?'),smsUi.indexOf('tab==="Auto Triggers & Templates"?',smsUi.indexOf('tab==="Delivery Logs"?')));
const loadReviewUi=smsUi.slice(smsUi.indexOf(" const loadLogs=async"),smsUi.indexOf(" return <section",smsUi.indexOf(" const loadLogs=async")));
assert.match(loadReviewUi,/setLogs\(null\);setBusy\(true\)/);
assert.match(loadReviewUi,/fetch\("\/api\/sms-logs",\{credentials:"same-origin",cache:"no-store"\}\)/);
assert.match(loadReviewUi,/result\.success!==true\|\|!Array\.isArray\(result\.data\)\|\|!Array\.isArray\(result\.manual_review\)/);
assert.match(loadReviewUi,/catch\{setLogs\(null\)/);
assert.match(reviewUi,/aria-label="Invoice SMS manual review"/);
assert.match(reviewUi,/logs\.manual_review\.map/);
assert.match(reviewUi,/JSON\.stringify\(logs\.data,null,2\)/);
assert.doesNotMatch(reviewUi,/send\(|retry\(|row\.(?:phone|message|last_error|recipient)/);
assert.match(smsUi,/onClick=\{\(\)=>\{setLogs\(null\);setTab\(name\);\}\}/);
console.log("PASS: existing Delivery Logs includes read-only SMS review table, clears stale results and provides no replay action.");

// Reuse the existing SQLite profile/recovery integration suite for OTP master-switch coverage.
await import("./test-staff-self-profile.mjs");
