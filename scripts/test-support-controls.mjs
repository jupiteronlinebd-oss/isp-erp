import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import ts from "typescript";

// Synthetic installation databases only; no external adapters or production credentials.
const require=createRequire(import.meta.url),modules=new Map();
let deliveryCalls=0;
function load(path){
  path=resolve(path);
  if(modules.has(path))return modules.get(path);
  const api={};modules.set(path,api);
  const source=ts.transpileModule(readFileSync(path,"utf8"),{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  runInNewContext(source,{exports:api,Response,Request,URL,Date,FormData,setTimeout,clearTimeout,crypto:globalThis.crypto,require:name=>{
    if(name.endsWith("installation-identity.server"))return {installationTenant:async env=>env.TEST_TENANT};
    if(name.endsWith("client-auth.server"))return {getClientSession:async env=>({customerId:env.TEST_CUSTOMER??7})};
    if(name.endsWith("auth.server"))return {getStaffSession:async env=>env.TEST_SESSION,isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin};
    if(name.endsWith("use-ui-language"))return {useUiLanguage:()=>({language:"en"})};
    if(name.endsWith("sms-vault.server"))return {sendSmsViaVault:async()=>{deliveryCalls++;return {success:true}}};
    if(name.endsWith("smart-noc.server"))return {nearestSplitter:async()=>null,verifiedOpticalSource:""};
    return name.startsWith(".")?load(resolve(dirname(path),name+".ts")):require(name);
  }},{filename:path});
  return api;
}
function fixture(tenant="fixture-a",conversation=false){
  const sql=new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE support_assistant_settings(tenant_id TEXT PRIMARY KEY,portal_enabled INTEGER DEFAULT 1,app_enabled INTEGER DEFAULT 1,
      acs_enabled INTEGER DEFAULT 0,cpe_enabled INTEGER DEFAULT 0,technician_id INTEGER,guide TEXT DEFAULT '',knowledge_rules TEXT DEFAULT '',
      notify_sms INTEGER DEFAULT 0,notify_whatsapp INTEGER DEFAULT 0);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER);
    INSERT INTO staff VALUES(4,'Fixture technician','technician',1),(5,'Inactive technician','technician',0);
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    ${conversation?"":"CREATE TABLE support_assistant_messages(original_message TEXT); INSERT INTO support_assistant_messages VALUES('Original customer message');"}
    CREATE TABLE notification_outbox(id INTEGER PRIMARY KEY,recipient_phone TEXT,channel TEXT,message_text TEXT,support_tenant TEXT,
      support_stage TEXT,status TEXT,attempts INTEGER DEFAULT 0,sent_at TEXT,error_message TEXT);`);
  if(conversation){
    sql.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY); INSERT INTO customers VALUES(7),(8); CREATE TABLE tickets(id INTEGER PRIMARY KEY)");
    const migration=readFileSync("migrations/2026-11-30_smart_noc_support_assistant.sql","utf8");
    sql.exec(migration.slice(migration.indexOf("CREATE TABLE IF NOT EXISTS support_assistant_messages"),migration.indexOf("CREATE TABLE IF NOT EXISTS support_onu_transitions")));
    sql.exec(migration.slice(migration.indexOf("CREATE TRIGGER IF NOT EXISTS support_original_first_copy")));
  }
  const db={prepare(query){const statement=sql.prepare(query);let args=[];return {
    bind(...values){args=values;return this},first(){return statement.get(...args)??null},all(){return {results:statement.all(...args)}},run(){return {meta:statement.run(...args)}}};},
    batch(statements){sql.exec("BEGIN");try{const result=statements.map(statement=>statement.run());sql.exec("COMMIT");return result}catch(error){sql.exec("ROLLBACK");throw error}}};
  return {sql,db,env:{DB:db,TEST_TENANT:tenant,TEST_SESSION:{staffId:3,role:"admin",permissions:[]}}};
}
const controls=load("app/lib/support-assistant.server.ts"),settings=load("app/routes/settings.network-connectors.tsx"),delivery=load("app/lib/support-delivery.server.ts");
const base={...controls.supportControlDefaults};
function put(f,tenant,value){f.sql.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(controls.supportControlsKey(tenant),value)}
function form(changes={},withControls=true){
  const values={portal:"on",app:"on",guide:"Existing instructions",rules:"hours=>Ask the support desk",technician:"4"};
  if(withControls){values.controls_version="1";for(const [key,value]of Object.entries(base))values[key]=controls.supportControlFlags.includes(key)?value===1?"on":undefined:String(value)}
  Object.assign(values,changes);
  const result=new FormData();for(const [key,value]of Object.entries(values))if(value!==undefined)result.set(key,value);
  return result;
}
const invoke=(f,body,origin="https://fixture.invalid")=>settings.action({context:{cloudflare:{env:f.env}},request:new Request("https://fixture.invalid/settings/network-connectors",{method:"POST",headers:{Origin:origin},body})});
const get=(f)=>settings.loader({context:{cloudflare:{env:f.env}},request:new Request("https://fixture.invalid/settings/network-connectors")});
const fingerprint=f=>JSON.stringify({controls:f.sql.prepare("SELECT * FROM settings ORDER BY key").all(),legacy:f.sql.prepare("SELECT * FROM support_assistant_settings ORDER BY tenant_id").all(),audit:f.sql.prepare("SELECT * FROM erp_audit_logs").all()});

const first=fixture();
assert.equal((await controls.assistantConfig(first.db,"fixture-a")).master_enabled,1);
const legacyOff=fixture();
legacyOff.sql.exec("INSERT INTO support_assistant_settings(tenant_id,portal_enabled,app_enabled) VALUES('fixture-a',0,0)");
const pausedLegacyConfig=await controls.assistantConfig(legacyOff.db,"fixture-a");
assert.equal(pausedLegacyConfig.master_enabled,0);
assert.equal(pausedLegacyConfig.controls_invalid,false);
for(const channel of ["portal","app","staff"])assert.equal(controls.supportChannelEnabled(pausedLegacyConfig,channel),false);
const legacyBefore=fingerprint(legacyOff);
await assert.rejects(controls.handleServiceRequest(legacyOff.env,7,"legacy-fixture-request","optical",pausedLegacyConfig,"en","Fixture request"),error=>error.status===404);
assert.equal(fingerprint(legacyOff),legacyBefore);
put(legacyOff,"fixture-a",JSON.stringify(base));
const explicitConfig=await controls.assistantConfig(legacyOff.db,"fixture-a");
assert.equal(explicitConfig.master_enabled,1);
assert.equal(explicitConfig.portal_enabled,0);assert.equal(explicitConfig.app_enabled,0);
assert.equal(controls.supportChannelEnabled(explicitConfig,"staff"),true);
first.sql.exec("INSERT INTO support_assistant_settings(tenant_id,portal_enabled,guide) VALUES('fixture-a',0,'Preserved guide')");
assert.equal((await controls.assistantConfig(first.db,"fixture-a")).portal_enabled,0);
assert.equal((await controls.assistantConfig(first.db,"fixture-a")).guide,"Preserved guide");
put(first,"fixture-a",JSON.stringify({...base,master_enabled:0}));
put(first,"fixture-b",JSON.stringify({...base,max_results:7}));
assert.equal((await controls.assistantConfig(first.db,"fixture-a")).master_enabled,0);
assert.equal((await controls.assistantConfig(first.db,"fixture-b")).max_results,7);
assert.equal((await controls.assistantConfig(first.db,"fixture-b")).master_enabled,1);
assert.throws(()=>controls.supportControlsKey(" "),/identity/);
const olderControls={...base};for(const key of controls.supportSafetyControlKeys)delete olderControls[key];
put(first,"fixture-a",JSON.stringify(olderControls));
assert.equal((await controls.assistantConfig(first.db,"fixture-a")).controls_invalid,false);
for(const key of controls.supportSafetyControlKeys)assert.equal((await controls.assistantConfig(first.db,"fixture-a"))[key],base[key]);
for(const invalid of ["", "{broken", "null", "[]", "1", "{}",JSON.stringify({...base,staff_enabled:"1"}),JSON.stringify({...base,max_results:101}),JSON.stringify({...base,revision_rate_per_minute:null}),null]){
  put(first,"fixture-a",invalid);
  const parsed=await controls.assistantConfig(first.db,"fixture-a");
  assert.equal(parsed.controls_invalid,true);
  for(const flag of controls.supportControlFlags)assert.equal(parsed[flag],0);
}
for(const [key,limit]of Object.entries(controls.supportControlLimits)){
  assert.equal(controls.validateSupportControls({...base,[key]:limit.min})[key],limit.min);
  assert.equal(controls.validateSupportControls({...base,[key]:limit.max})[key],limit.max);
  for(const invalid of [limit.min-1,limit.max+1,NaN,Infinity,"20",null])assert.throws(()=>controls.validateSupportControls({...base,[key]:invalid}));
  if(key!=="low_rx_threshold_dbm")assert.throws(()=>controls.validateSupportControls({...base,[key]:limit.min+0.5}));
}
assert.equal(controls.validateSupportControls({...base,low_rx_threshold_dbm:-25.5}).low_rx_threshold_dbm,-25.5);
await assert.rejects(controls.assistantConfig({prepare(){throw Error("Database unavailable")}},"fixture-a"),/Database unavailable/);
const config={...await controls.assistantConfig(first.db,"fixture-b"),portal_enabled:1,app_enabled:1};
for(const channel of ["portal","app","staff"]){assert.equal(controls.supportChannelEnabled(config,channel),true);assert.equal(controls.supportChannelEnabled({...config,master_enabled:0},channel),false)}
assert.equal(controls.supportChannelEnabled({...config,staff_enabled:0},"staff"),false);
assert.equal(controls.supportChannelEnabled({...config,staff_enabled:0},"portal"),true);
console.log("PASS defaults preserve legacy settings; tenant separation; strict bounds; corrupt controls fail closed; database errors propagate; master/channel gating.");

const f=fixture();
f.env.TEST_SESSION=null;
await assert.rejects(invoke(f,form()),error=>error.status===401);
f.env.TEST_SESSION={staffId:4,role:"technician",permissions:["support","settings"]};
await assert.rejects(invoke(f,form()),error=>error.status===403);
await assert.rejects(get(f),error=>error.status===403);
f.env.TEST_SESSION={staffId:3,role:"admin",permissions:[]};
await assert.rejects(invoke(f,form(),"https://another.invalid"),error=>error.status===403);
put(f,"fixture-b",JSON.stringify({...base,max_results:9}));
const saved=await invoke(f,form({master_enabled:undefined,reports_enabled:undefined,max_results:"32",tenant_id:"fixture-b"}));
assert.equal(saved.data.saved,true);
assert.equal((await controls.assistantConfig(f.db,"fixture-a")).master_enabled,0);
assert.equal((await controls.assistantConfig(f.db,"fixture-a")).reports_enabled,0);
assert.equal((await controls.assistantConfig(f.db,"fixture-a")).max_results,32);
assert.equal((await controls.assistantConfig(f.db,"fixture-b")).max_results,9);
assert.equal((await get(f)).data.config.master_enabled,0);
assert.equal(f.sql.prepare("SELECT count(*) n FROM erp_audit_logs").get().n,1);
assert.equal(f.sql.prepare("SELECT original_message FROM support_assistant_messages").get().original_message,"Original customer message");
const before=fingerprint(f);
for(const changes of [{max_results:"0"},{max_results:"101"},{max_results:undefined},{telemetry_max_age_seconds:"29"},
  {pon_outage_window_seconds:"1801"},{low_rx_threshold_dbm:"-41"},{pon_outage_min_customers:"1"},{acs:"on"},{cpe:"on"},{technician:"5"},{rules:"invalid rule"},{controls_version:"2"}]){
  const result=await invoke(f,form(changes));assert.equal(result.data.saved,false);assert.equal(fingerprint(f),before);
}
const duplicate=form();duplicate.append("master_enabled","on");
assert.equal((await invoke(f,duplicate)).data.saved,false);assert.equal(fingerprint(f),before);
const missingNumber=form();missingNumber.set("max_results","");
assert.equal((await invoke(f,missingNumber)).data.saved,false);assert.equal(fingerprint(f),before);
// Audit failure must roll back both the legacy row and the tenant control JSON.
f.sql.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'Fixture audit failure'); END");
await assert.rejects(invoke(f,form({guide:"Must roll back"})),/Fixture audit failure/);
assert.equal(fingerprint(f),before);
f.sql.exec("DROP TRIGGER audit_failure");
assert.equal((await invoke(f,form({guide:"Older open form"},false))).data.saved,true);
assert.equal((await controls.assistantConfig(f.db,"fixture-a")).master_enabled,0);
assert.equal((await controls.assistantConfig(f.db,"fixture-a")).max_results,32);
f.sql.exec("UPDATE support_assistant_settings SET acs_enabled=1 WHERE tenant_id='fixture-a'");
assert.equal((await invoke(f,form({acs:"on"}))).data.saved,true);
assert.equal((await controls.assistantConfig(f.db,"fixture-a")).acs_enabled,1);
assert.equal((await invoke(f,form())).data.saved,true);
assert.equal((await controls.assistantConfig(f.db,"fixture-a")).acs_enabled,0);
console.log("PASS admin-only same-origin save; OFF controls remain accessible to admin; atomic audit rollback; validation without writes; legacy form and adapter preference preservation.");

const paused=fixture("owner_standalone");
put(paused,"owner_standalone",JSON.stringify({...base,master_enabled:0}));
paused.sql.exec("INSERT INTO support_assistant_settings(tenant_id,notify_sms) VALUES('owner_standalone',1); INSERT INTO notification_outbox(id,recipient_phone,channel,message_text,support_tenant,support_stage,status) VALUES(1,'fixture-recipient','sms','Fixture notification','owner_standalone','created','pending')");
Object.assign(paused.env,{SMS_VAULT_LIVE_ENABLED:"1",SMS_VAULT_ROOT_KEY:"synthetic-key",SMS_APPROVED_ENDPOINTS_JSON:JSON.stringify({android_sim_gateway:{}})});
await delivery.deliverSupportNotifications(paused.env);
assert.equal(deliveryCalls,0);assert.equal(paused.sql.prepare("SELECT status FROM notification_outbox").get().status,"pending");
await assert.rejects(controls.handleServiceRequest({DB:{prepare(){throw Error("Must not query")}}},7,"fixture-request","wifi",{...config,master_enabled:0},"en","Fixture service request"),error=>error.status===404);
put(paused,"owner_standalone",JSON.stringify(base));
await delivery.deliverSupportNotifications(paused.env);
assert.equal(deliveryCalls,1);assert.equal(paused.sql.prepare("SELECT status FROM notification_outbox").get().status,"sent");
console.log("PASS master OFF blocks service creation and pauses notification queue; re-enabling resumes the existing mocked relay without losing queued records.");

const chat=load("app/lib/support-conversation.server.ts");
const send=(f,input,channel="portal",customer=7,tenant=f.env.TEST_TENANT)=>chat.supportPost({...f.env,TEST_CUSTOMER:customer,TEST_TENANT:tenant},new Request("https://fixture.invalid/api/client/support-assistant",{
  method:"POST",headers:{Origin:"https://fixture.invalid","Content-Type":"application/json"},body:JSON.stringify(input)}),channel);
const newMessage=text=>({requestId:crypto.randomUUID(),message:text});
const revisionCount=f=>f.sql.prepare("SELECT count(*) n FROM support_assistant_revisions").get().n;
const sending=fixture("fixture-a",true);
put(sending,"fixture-a",JSON.stringify({...base,message_rate_per_minute:2}));
const nonsense=newMessage("zqxv what is this unrelated item"),secondMessage=newMessage("another unrelated item");
assert.match((await (await send(sending,nonsense)).json()).answer,/Ask about your bill/);
await send(sending,nonsense);await send(sending,secondMessage);
assert.equal(sending.sql.prepare("SELECT count(*) n FROM support_assistant_messages WHERE sender='customer'").get().n,2);
assert.equal(sending.sql.prepare("SELECT count(*) n FROM support_assistant_requests").get().n,0);
assert.equal(sending.sql.prepare("SELECT count(*) n FROM tickets").get().n,0);
await assert.rejects(send(sending,newMessage("third unrelated item")),error=>error.status===429&&error.headers.get("Retry-After")==="60");
await assert.rejects(send(sending,newMessage("app retry item"),"app"),error=>error.status===429);
const banglaRate=await send(sending,{...newMessage("আরেকটি অপ্রাসঙ্গিক কথা"),language:"bn"}).catch(error=>error);
assert.equal(banglaRate.status,429);assert.match((await banglaRate.json()).error,/এক মিনিট/);
await send(sending,newMessage("second customer unrelated item"),"portal",8);
await send(sending,newMessage("separate tenant unrelated item"),"portal",7,"fixture-b");
const expired=fixture("fixture-a",true);put(expired,"fixture-a",JSON.stringify({...base,message_rate_per_minute:1}));
expired.sql.prepare("INSERT INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,original_message,created_at) VALUES('fixture-a',7,?,'customer','Earlier item',datetime('now','-2 minutes'))").run(crypto.randomUUID());
await send(expired,newMessage("new unrelated item after waiting"));
console.log("PASS unsupported questions use bounded built-in guidance without tickets; new-message rate is shared across channels, isolated by customer/tenant, and permits retries after the time window.");

const editing=fixture("fixture-a",true);put(editing,"fixture-a",JSON.stringify({...base,message_rate_per_minute:30,revision_rate_per_minute:2}));
const editMessages=[newMessage("item alpha"),newMessage("item beta"),newMessage("item gamma")];
for(const message of editMessages)await send(editing,message);
await send(editing,{op:"edit",requestId:editMessages[0].requestId,message:"edited alpha"});
await send(editing,{op:"edit",requestId:editMessages[1].requestId,message:"edited beta"});
await assert.rejects(send(editing,{op:"hide",requestId:editMessages[2].requestId}),error=>error.status===429&&error.headers.get("Retry-After")==="60");
await assert.rejects(send(editing,{op:"hide",requestId:editMessages[2].requestId},"app"),error=>error.status===429);
const banglaRevisionRate=await send(editing,{op:"hide",requestId:editMessages[2].requestId,language:"bn"}).catch(error=>error);
assert.equal(banglaRevisionRate.status,429);assert.match((await banglaRevisionRate.json()).error,/এক মিনিট/);
assert.equal((await (await send(editing,{op:"edit",requestId:editMessages[0].requestId,message:"edited alpha"})).json()).unchanged,true);
assert.equal(revisionCount(editing),2);
await assert.rejects(send(editing,{op:"hide",requestId:editMessages[0].requestId},"portal",8),error=>error.status===403);
await assert.rejects(send(editing,{op:"hide",requestId:editMessages[0].requestId},"portal",7,"fixture-b"),error=>error.status===403);
const limited=fixture("fixture-a",true);put(limited,"fixture-a",JSON.stringify({...base,revision_rate_per_minute:30,max_revisions_per_message:2}));
const original=newMessage("An unrelated original item");await send(limited,original);
await Promise.all([send(limited,{op:"edit",requestId:original.requestId,message:"Same edited item"}),send(limited,{op:"edit",requestId:original.requestId,message:"Same edited item"})]);
assert.equal(revisionCount(limited),1);
await Promise.all([send(limited,{op:"hide",requestId:original.requestId}),send(limited,{op:"hide",requestId:original.requestId})]);
assert.equal(revisionCount(limited),2);
assert.equal((await (await send(limited,{op:"hide",requestId:original.requestId})).json()).unchanged,true);
await assert.rejects(send(limited,{op:"edit",requestId:original.requestId,message:"Third changed item"}),error=>error.status===409);
const banglaCap=await send(limited,{op:"edit",requestId:original.requestId,message:"Third changed item",language:"bn"}).catch(error=>error);
assert.equal(banglaCap.status,409);assert.match((await banglaCap.json()).error,/সীমা শেষ/);
assert.equal(limited.sql.prepare("SELECT original_message FROM support_assistant_messages WHERE request_id=? AND sender='customer'").get(original.requestId).original_message,original.message);
const flagged=newMessage("fuck unrelated item");await send(limited,flagged);
await assert.rejects(send(limited,{op:"hide",requestId:flagged.requestId}),error=>error.status===403);
await assert.rejects(send(limited,{op:"edit",requestId:flagged.requestId,message:"clean replacement"}),error=>error.status===403);
assert.throws(()=>limited.sql.exec("DELETE FROM support_assistant_messages"),/immutable/);
assert.throws(()=>limited.sql.exec("DELETE FROM support_assistant_revisions"),/immutable/);
const revisionExpired=fixture("fixture-a",true);put(revisionExpired,"fixture-a",JSON.stringify({...base,revision_rate_per_minute:1}));
const earlier=newMessage("Earlier unrelated item");await send(revisionExpired,earlier);
revisionExpired.sql.prepare("INSERT INTO support_assistant_revisions(tenant_id,customer_id,request_id,body,created_at) VALUES('fixture-a',7,?,'Earlier revision',datetime('now','-2 minutes'))").run(earlier.requestId);
await send(revisionExpired,{op:"edit",requestId:earlier.requestId,message:"Current revision"});
console.log("PASS atomic per-customer revision rate across messages/channels; concurrent identical edit/hide deduplication; per-message cap; immutable originals/revisions; abusive message lock; ownership/tenant protection; timed retry.");
