// Actual TypeScript enqueue, authenticated poll/ACK and inventory SQL against
// isolated SQLite. This does not emulate or claim to execute RouterOS scripts.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto,createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const native=value=>JSON.parse(JSON.stringify(value));
function load(path,imports={},suffix=""){
 const exports={};
 const js=ts.transpileModule(read(path)+suffix,{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(js.diagnostics?.length||0,0,path);
 runInNewContext(js.outputText,{exports,Request,Response,Headers,URL,TextEncoder,TextDecoder,crypto:webcrypto,Date,Intl,console:{warn(){},error(){},log(){}},
  require:name=>{assert.ok(Object.hasOwn(imports,name),"Unexpected import "+name);return imports[name];}},{filename:path,timeout:5000});
 return exports;
}
const model=load("app/lib/mikrotik-workspace.ts"),collectionModel=load("app/lib/mikrotik-collection.ts");
const collector=load("app/lib/collector-policy.server.ts");
const collection=load("app/lib/mikrotik-collection.server.ts",{"./collector-policy.server":collector,"./mikrotik-collection":collectionModel});
const grace=load("app/lib/customer-grace.ts");
const operationSchema=load("app/lib/mikrotik-agent-operations-schema.server.ts");
let featureOn=true;
const installation={installationTenant:async env=>(await env.DB.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1").first()).tenant_id};
const feature={featureEnabled:async()=>featureOn};
const modes={modesFor:async(db,id)=>(await db.prepare("SELECT * FROM mikrotik_router_connection_modes WHERE router_id=?").bind(id).all()).results};
const maintenance={routerMaintenance:async(db,id)=>(await db.prepare("SELECT paused FROM router_maintenance_policies WHERE router_id=?").bind(id).first())||{paused:0}};
const workspace=load("app/lib/mikrotik-workspace.server.ts",{
 "./router-card":{},"./mikrotik-neighbors":{},"./mikrotik-native.server":{},"./installation-identity.server":installation,"./auth.server":{},
 "./hardware-permissions.server":{},"./hardware-permissions":{},"./mikrotik-workspace":model,"./mikrotik-cascade.server":modes,
 "./router-maintenance.server":maintenance,"./mikrotik-collection.server":collection,"./mikrotik-agent-operations-schema.server":operationSchema
});
const receiverCards=[];
const receiverKickLookups=[];
let receiverKickUptime=null;
let customerSessionFixture=null;
let receiverReservation=null;
const receiverPages=[];
const receiverMembership=[];
let failReceiverPage=false;
let failReceiverCard=false;
const storageGuard=load("app/lib/storage-governance.server.ts");
const batchProtocol=load("workers/lib/mikrotik-agent-batch.ts",{
 "../../app/lib/storage-governance.server":storageGuard,
 "../../app/lib/installation-identity.server":installation,"../../app/lib/enterprise-controls.server":feature,
 "../../app/lib/mikrotik-collection.server":collection,"../../app/lib/mikrotik-workspace":model,
 "../../app/lib/mikrotik-agent-operations-schema.server":operationSchema,
 "../../app/lib/collector-telemetry.server":{storeCollectorSample:async(_env,family,source,id,payload)=>{
   if(failReceiverCard)throw Error("receiver unavailable");
   receiverCards.push(native({family,source,id,payload}));
 },countCollectorOnlineAccounts:async(_env,router,generation,names)=>{
   receiverMembership.push(native({router,generation,names}));
   return 1;
 },readCollectorSessionProjection:async(_env,router,generation)=>{
   if(failReceiverPage)throw Error("receiver unavailable");
   return receiverPages.filter(entry=>entry.router===router&&entry.generation===generation&&entry.page)
    .flatMap(entry=>entry.page.rows);
 },mirrorCollectorSessionPage:async(_env,router,generation,expected,expires,page,validateOnly)=>{
   if(failReceiverPage)throw Error("receiver unavailable");
   receiverPages.push(native({router,generation,expected,expires,page,validateOnly}));
 }},
});
const agent=load("workers/lib/mikrotik-agent.ts",{
 "../../app/lib/storage-governance.server":storageGuard,
 "../../app/lib/collector-telemetry.server":{
  collectorSessionGeneration:async(_env,_tenant,router)=>sql.prepare("SELECT published_generation,published_at_ms FROM mikrotik_agent_sync_batches WHERE router_id=? AND stream='sessions'").get(router),
  readCollectorCustomerSessions:async(_env,_router,generation,customers,claim)=>{
   if(!customerSessionFixture||generation!==customerSessionFixture.generation||!customers.includes(customerSessionFixture.customer))return [];
   if(claim){
    if(receiverReservation)return [];
    assert.equal(claim.incarnation,customerSessionFixture.incarnation);
    receiverReservation=claim.request;
   }
   return [customerSessionFixture];
  },
  readCollectorSessionUptime:async(_env,router,generation,username,session)=>{
  receiverKickLookups.push({router,generation,username,session});
  return receiverKickUptime;
 }},
 "./mikrotik-agent-batch":batchProtocol,
 "../../app/lib/turbo-boost.server":{turboDeliveryProfile:async(_env,_customer,_router,_command,profile)=>profile,acknowledgeTurboBoost:async()=>{}},
 "../../app/lib/mikrotik-workspace":model,"../../app/lib/payment-tenant-policy.server":{paymentPortalTenant:()=>"fixture-tenant"},
 "../../app/lib/router-maintenance.server":maintenance,"../../app/lib/ipam-router-binding.server":{},
 "../../app/lib/mikrotik-collection.server":collection,"../../app/lib/mikrotik-cascade.server":modes,
 "../../app/lib/onu-bridge.server":{},"../../app/lib/customer-grace":grace,"../../app/lib/pppoe-secret.server":{decryptPppoeSecret:async()=>"fixture-password"},
 "../../app/lib/olt-router-discovery.server":{},"../../app/lib/network-discovery.server":{},
 "../../app/lib/installation-identity.server":installation,"../../app/lib/enterprise-controls.server":feature,
 "../../app/lib/mikrotik-workspace.server":workspace,"../../app/lib/mikrotik-agent-operations-schema.server":operationSchema
},"\nexport const operationsTestOnly={claimAgentOperation};");
const token="josmt_"+"a".repeat(64),hash=createHash("sha256").update(token).digest("hex");
const sql=new DatabaseSync(":memory:");
sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
 CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
 CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE scope_hardware_permissions(scope TEXT,grants_json TEXT);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER,access_level TEXT);
 CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
 CREATE TABLE network_workspace_visibility(tenant_id TEXT,role TEXT,disabled_json TEXT);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,connection_mode TEXT,branch_id INTEGER,pop_id INTEGER,last_test_at TEXT,last_test_status TEXT,last_test_message TEXT,updated_at TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,mikrotik_profile_name TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,mikrotik_router_id INTEGER,package_id INTEGER,archived_at TEXT,updated_at TEXT,mikrotik_profile TEXT,pppoe_secret_ciphertext TEXT,status TEXT,billing_status TEXT,is_vip INTEGER,expire_date TEXT,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT,pending_token_hash TEXT,is_active INTEGER,last_seen_at TEXT,online_since_at TEXT,created_at TEXT,agent_version TEXT,profiles_synced_at TEXT,last_error TEXT,last_latency_ms REAL,last_latency_at TEXT,accounting_last_requested_at TEXT,ping_last_requested_at TEXT);
 CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,is_active_route INTEGER);
 CREATE TABLE router_maintenance_policies(tenant_id TEXT,router_id INTEGER,paused INTEGER);
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY AUTOINCREMENT,router_id INTEGER,customer_id INTEGER,operation TEXT CHECK(operation='sync'),status TEXT DEFAULT 'pending' CHECK(status IN('pending','claimed','completed','failed')),force_password INTEGER DEFAULT 0,attempt_count INTEGER DEFAULT 0,requested_at TEXT DEFAULT (datetime('now')),claimed_at TEXT,completed_at TEXT,last_error TEXT);
 CREATE UNIQUE INDEX idx_mikrotik_agent_one_open_command ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
 CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY,customer_id INTEGER,actor_staff_id INTEGER,action TEXT,changes_json TEXT);
 CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,status_source TEXT,offline_since TEXT,last_online_at TEXT,last_checked_at TEXT,last_session_id TEXT,updated_at TEXT,online_since TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT,rate_limit TEXT,local_address TEXT,remote_address TEXT,last_synced_at TEXT);
 CREATE TABLE client_import_results(tenant_id TEXT,job_id TEXT,customer_id INTEGER,username TEXT,decision TEXT);
 CREATE TABLE client_import_jobs(tenant_id TEXT,job_id TEXT,router_id INTEGER,staff_id INTEGER);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,archived_at TEXT,status TEXT,due_date TEXT,amount REAL);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
 INSERT INTO reseller_wallet_installation VALUES(1,'fixture-tenant');
 INSERT INTO staff VALUES(1,'admin',1),(2,'operator',1);
 INSERT INTO erp_mikrotik_routers(id,name,is_active,connection_mode,branch_id,pop_id) VALUES(5,'Fixture',1,'router_agent',10,20),(6,'Foreign',1,'router_agent',30,40);
 INSERT INTO packages VALUES(1,5,'0010');
 INSERT INTO customers VALUES(1,'000123','pppoe',5,1,NULL,'2026-01-01 00:00:00','0010','fixture-ciphertext','active','active',0,'2999-12-31',10,20);
 INSERT INTO mikrotik_router_agent_tokens(router_id,token_hash,is_active,last_seen_at) VALUES(5,'${hash}',1,datetime('now'));
 INSERT INTO mikrotik_router_connection_modes VALUES(5,'outbound_agent',1,0);
 INSERT INTO mikrotik_ppp_profiles(router_id,profile_name) VALUES(5,'0010');
 INSERT INTO customer_connection_state(customer_id,connection_status,last_session_id,last_checked_at) VALUES(1,'online','80000001',datetime('now'));
 INSERT INTO settings(key,value) VALUES('mikrotik.agent.operations.5','1');
 INSERT INTO invoices VALUES(1,1,NULL,'paid','2999-12-31',500);
 INSERT INTO payments VALUES(1,1,1,500,0,'completed');`);
for(const file of ["migrations/0143_mikrotik_service_state.sql","migrations/2026-11-13_customer_connection_queue.sql","migrations/2026-12-05-mikrotik-sync-workspace.sql","migrations/2026-12-02-mikrotik-agent-operations.sql"])
 sql.exec(read(file));
sql.exec(read("migrations/2026-12-02-mikrotik-agent-operations.sql")); // Idempotent migration.
let beforeBatch=null,afterMetadataRead=null,failStatement=null,maxBatchStatements=0;
const statement=(query,args=[])=>({query,args,
 bind(...next){return statement(query,next);},
 async first(){const row=sql.prepare(query).get(...args)??null;
  if(afterMetadataRead&&query.startsWith("SELECT * FROM mikrotik_agent_command_metadata")){const fn=afterMetadataRead;afterMetadataRead=null;fn();}return row;},
 async all(){return {results:sql.prepare(query).all(...args)};},
 async run(){return this.runSync();},
 runSync(){if(failStatement?.(query)){failStatement=null;throw Error("fixture injected SQL failure");}return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};}
});
const DB={prepare:statement,async batch(statements){
 maxBatchStatements=Math.max(maxBatchStatements,statements.length);
 if(beforeBatch){const fn=beforeBatch;beforeBatch=null;fn(statements);}
 sql.exec("BEGIN");try{const result=statements.map(s=>s.runSync());sql.exec("COMMIT");return result;}catch(error){sql.exec("ROLLBACK");throw error;}
}};
const env={DB},actor={staffId:1},tenant="fixture-tenant";
const setting=(key,value)=>value===null?sql.prepare("DELETE FROM settings WHERE key=?").run(key):sql.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,value);
const state=id=>sql.prepare("SELECT q.*,m.kind,m.claim_token,m.outcome,m.receipt_json FROM mikrotik_agent_commands q LEFT JOIN mikrotik_agent_command_metadata m ON m.command_id=q.id WHERE q.id=?").get(id);
const counts=()=>native([sql.prepare("SELECT * FROM customer_connection_control").all(),sql.prepare("SELECT * FROM customer_mikrotik_service_state").all(),sql.prepare("SELECT * FROM customers").all(),sql.prepare("SELECT * FROM invoices").all(),sql.prepare("SELECT * FROM payments").all()]);
const observed=()=>sql.prepare("SELECT * FROM mikrotik_agent_session_observations WHERE tenant_id=? AND router_id=5 AND customer_id=1").get(tenant);
async function enqueue(overrides={}){
 const input={op:"pppoe-caller-id",customer_id:1,expected_version:0,request_id:webcrypto.randomUUID(),caller_id:"02-11-22-33-44-55",...(overrides.op==="pppoe-kick"?{session_incarnation:observed()?.incarnation}:{}),...overrides};
 const r=await agent.enqueueMikrotikAgentOperation(env,actor,tenant,5,input);return {status:r.status,body:await r.json(),input};
}
async function http(path,body,authorization="Bearer "+token){
 const request=new Request("https://fixture.invalid/api/mikrotik/agent/"+path,{method:"POST",headers:{"Content-Type":"application/json",Authorization:authorization},body:JSON.stringify(body)});
 const response=await (path==="poll"?agent.handleMikrotikAgentPoll:agent.handleMikrotikAgentAck)(request,env);
 return {status:response.status,headers:Object.fromEntries(response.headers),body:await response.json()};
}
const poll=extra=>http("poll",{agent_version:"1.23",pppoe_operations_version:1,...extra});
const ack=result=>http("ack",{results:[result]});
const receipt=command=>command.operation==="kick"?{...command,success:true,kicked:true}:{id:command.id,operation:"sync",operation_token:command.operation_token,control_version:command.control_version,username:command.username,caller_id:command.caller_id,enabled:command.enabled,online:false,profile:command.profile,profile_synced:true,success:true};
async function completeMac(input={}){
 const queued=await enqueue(input);assert.equal(queued.status,202,JSON.stringify(queued));
 const response=await poll();assert.equal(response.status,200);assert.equal(response.body.commands.length,1);
 const command=response.body.commands[0];assert.equal(command.id,queued.body.command_id);assert.equal(command.control_version,input.expected_version??0);assert.equal(command.operation,"sync");
 return {queued,command,result:receipt(command)};
}

// Strict explicit MAC, current observed sessions, capability and tenant scope.
for(const caller_id of [null,true,"multicast","01:22:33:44:55:66","00:00:00:00:00:00","FF:FF:FF:FF:FF:FF"])
 assert.equal((await enqueue({caller_id})).status,400);
for(const bad of [{customer_id:"1"},{expected_version:"0"},{expected_version:-1},{request_id:"not-a-uuid"},{op:"other"}])assert.equal((await enqueue(bad)).status,400);
setting("mikrotik.agent.operations.5","0");assert.equal((await enqueue()).status,409);
assert.equal((await poll({pppoe_operations_version:1})).status,200);
assert.equal((await agent.enqueueMikrotikAgentOperation(env,actor,"foreign",5,{op:"pppoe-caller-id",customer_id:1,expected_version:0,request_id:webcrypto.randomUUID(),caller_id:""})).status,403);
for(const [change,restore] of [
 ["UPDATE customers SET protocol_type='hotspot'","UPDATE customers SET protocol_type='pppoe'"],
 ["UPDATE customers SET mikrotik_router_id=6","UPDATE customers SET mikrotik_router_id=5"],
 ["INSERT INTO customer_network_devices VALUES(1,6,'online')","DELETE FROM customer_network_devices"],
 ["INSERT INTO customers(id,username,protocol_type,status) VALUES(2,'000123','pppoe','active')","DELETE FROM customers WHERE id=2"],
 ["UPDATE staff SET is_active=0 WHERE id=1","UPDATE staff SET is_active=1 WHERE id=1"],
 ["INSERT INTO enterprise_staff_scopes VALUES(1,30,40)","DELETE FROM enterprise_staff_scopes"],
 ["INSERT INTO network_workspace_visibility VALUES('fixture-tenant','*','[\"action.edit\"]')","DELETE FROM network_workspace_visibility"],
 ["INSERT INTO router_maintenance_policies VALUES('fixture-tenant',5,1)","DELETE FROM router_maintenance_policies"],
 ["UPDATE mikrotik_router_connection_modes SET enabled=0","UPDATE mikrotik_router_connection_modes SET enabled=1"]
]){sql.exec(change);assert.equal((await enqueue()).status,409,change);sql.exec(restore);}
featureOn=false;assert.equal((await enqueue()).status,403);featureOn=true;
sql.exec("INSERT INTO enterprise_staff_scopes VALUES(1,10,20); INSERT INTO staff_branch_scopes VALUES(1,10,20,'write'); UPDATE customers SET branch_id=30");
assert.equal((await enqueue()).status,409,"scoped staff cannot target a customer hidden from this router's location");
sql.exec("UPDATE customers SET branch_id=10; DELETE FROM enterprise_staff_scopes; DELETE FROM staff_branch_scopes");

// Actual HTTP poll -> typed MAC ACK. The canonical engine keeps the password,
// profile and intended ON/OFF behavior, and only an explicit operation adds MAC.
const original=counts();
const mac=await completeMac();assert.equal(mac.command.caller_id,"02:11:22:33:44:55");assert.equal(mac.command.username,"000123");assert.equal(mac.command.password,"fixture-password");assert.equal(mac.command.profile,"0010");
assert.equal((await enqueue()).status,409,"busy customer cannot receive a second command");
const duplicateRequest=await enqueue(mac.queued.input);assert.equal(duplicateRequest.status,200);assert.equal(duplicateRequest.body.duplicate,true);
const conflicting=await enqueue({...mac.queued.input,caller_id:""});assert.equal(conflicting.status,409);
for(const bad of [{success:"true"},{id:String(mac.command.id)},{control_version:"0"},{operation_token:webcrypto.randomUUID()},{username:"renamed"},{caller_id:"02:AA:BB:CC:DD:EE"},{enabled:true,online:"false"}]){
 const r=await ack({...mac.result,...bad});assert.equal(r.status,200);assert.deepEqual(r.body,{success:true,accepted:0,failed:1});assert.equal(state(mac.command.id).status,"claimed");assert.equal(state(mac.command.id).outcome,null);
}
const good=await ack(mac.result);assert.deepEqual(good.body,{success:true,accepted:1,failed:0});assert.equal(state(mac.command.id).status,"completed");assert.equal(state(mac.command.id).outcome,"verified");
assert.equal((await ack(mac.result)).body.accepted,1,"verified matching receipt duplicate is idempotent");
assert.equal((await ack({...mac.result,success:false})).body.accepted,0,"contradicting duplicate is not a verified receipt");
assert.deepEqual(counts().slice(2),original.slice(2),"MAC sync never modifies customers or billing");
const unbind=await completeMac({caller_id:""});assert.equal(unbind.command.caller_id,"");assert.equal((await ack(unbind.result)).body.accepted,1);

// The metadata authority CAS and all canonical observation writes are atomic.
const atomic=await completeMac();
failStatement=query=>query.startsWith("INSERT INTO customer_mikrotik_service_state");
await assert.rejects(ack(atomic.result),/injected SQL failure/);
assert.equal(state(atomic.command.id).status,"claimed");assert.equal(state(atomic.command.id).outcome,null);
assert.equal((await ack(atomic.result)).body.accepted,1,"a rolled-back receipt can be acknowledged safely");
const renamed=await completeMac(),beforeRename=counts();
beforeBatch=()=>sql.exec("UPDATE customers SET username='changed' WHERE id=1");
assert.equal((await ack(renamed.result)).body.accepted,0);assert.equal(state(renamed.command.id).outcome,null);
assert.deepEqual(counts().slice(0,2),beforeRename.slice(0,2),"race cannot mutate service observations");
sql.exec("UPDATE customers SET username='000123' WHERE id=1");
assert.equal((await ack(renamed.result)).body.accepted,1);
for(const [change,restore] of [
 ["INSERT INTO hrm_staff_account_controls VALUES(1,0,0)","DELETE FROM hrm_staff_account_controls"],
 ["INSERT INTO network_workspace_visibility VALUES('fixture-tenant','*','[\"tab.clients\"]')","DELETE FROM network_workspace_visibility"],
 ["INSERT INTO network_workspace_visibility VALUES('fixture-tenant','*','[\"mode.outbound_agent\"]')","DELETE FROM network_workspace_visibility"]
]){
 const race=await completeMac(),before=counts();
 beforeBatch=()=>sql.exec(change);
 assert.equal((await ack(race.result)).body.accepted,0,change);assert.equal(state(race.command.id).outcome,null);
 assert.deepEqual(counts(),before,"current authorization loss prevents all typed ACK observations");
 sql.exec(restore);assert.equal((await ack(race.result)).body.accepted,1);
}
sql.exec("INSERT INTO enterprise_staff_scopes VALUES(2,10,20); INSERT INTO staff_branch_scopes VALUES(2,10,20,'write'); INSERT INTO roles VALUES(1,1); INSERT INTO staff_role_assignments VALUES(2,1); INSERT INTO permissions VALUES(1,'customers.view'),(2,'customers.update'),(3,'network.mikrotik.manage'); INSERT INTO role_permissions VALUES(1,1,1),(1,2,1),(1,3,1)");
actor.staffId=2;
const scopedOperation=await completeMac();
beforeBatch=()=>sql.exec("UPDATE role_permissions SET allowed=0 WHERE permission_id=2");
assert.equal((await ack(scopedOperation.result)).body.accepted,0,"current delegated permission is rechecked in the final transaction");
sql.exec("UPDATE role_permissions SET allowed=1 WHERE permission_id=2");
assert.equal((await ack(scopedOperation.result)).body.accepted,1);actor.staffId=1;

// One-shot exact-session kick neither changes the configured secret nor turns
// a lost/negative ACK into permission to disconnect a later session.
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000001",session_uptime:"00:10:00"}]});
assert.equal((await enqueue({op:"pppoe-kick",session_id:"missing"})).status,409);
const kick=await enqueue({op:"pppoe-kick",session_id:"80000001"});assert.equal(kick.status,202);
const kickPoll=await poll(),kickCommand=kickPoll.body.commands[0];assert.equal(kickCommand.operation,"kick");
assert.equal(Object.hasOwn(kickCommand,"password"),false);assert.equal(Object.hasOwn(kickCommand,"enabled"),false);assert.equal(kickCommand.session_id,"80000001");
const kickBefore=counts(),kickAck=receipt(kickCommand);
assert.equal((await ack({...kickAck,session_id:"new-session"})).body.accepted,0);
assert.equal((await ack({...kickAck,session_uptime_seconds:"600"})).body.accepted,0);
assert.equal((await ack({...kickAck,session_uptime_seconds:601})).body.accepted,0);
assert.equal((await ack(kickAck)).body.accepted,1);assert.deepEqual(counts(),kickBefore);
assert.equal((await ack(kickAck)).body.accepted,1);assert.equal((await enqueue({op:"pppoe-kick",session_id:"80000001"})).status,409);
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000002",session_uptime:"00:10:00"}]});
const lost=await enqueue({op:"pppoe-kick",session_id:"80000002"});assert.equal(lost.status,202);
const lostCommand=(await poll()).body.commands[0];
sql.prepare("UPDATE mikrotik_agent_commands SET claimed_at=datetime('now','-3 minutes') WHERE id=?").run(lost.body.command_id);
assert.deepEqual((await poll()).body.commands,[]);assert.equal(state(lost.body.command_id).outcome,"unknown");assert.equal(state(lost.body.command_id).attempt_count,1);
assert.equal((await ack(receipt(lostCommand))).body.accepted,0);assert.equal((await enqueue({op:"pppoe-kick",session_id:"80000002"})).status,409);
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000003",session_uptime:"00:10:00"}]});
const failedKick=await enqueue({op:"pppoe-kick",session_id:"80000003"});assert.equal(failedKick.status,202);
const failCommand=(await poll()).body.commands[0];
assert.equal((await ack({...receipt(failCommand),success:false,kicked:false,error:"session_absent"})).body.failed,1);assert.equal(state(failCommand.id).outcome,"failed");assert.deepEqual((await poll()).body.commands,[]);

// Unknown outcome stays protected across heartbeats and observation gaps.
// Only complete positive absence or a verified uptime reset proves a new
// incarnation; partial, malformed and omitted snapshots cannot authorize it.
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000004",session_uptime:"00:20:00"}]});
const incarnation=observed().incarnation;
const unknown=await enqueue({op:"pppoe-kick",session_id:"80000004"});assert.equal(unknown.status,202);
const unknownCommand=(await poll()).body.commands[0];
sql.prepare("UPDATE mikrotik_agent_commands SET claimed_at=datetime('now','-3 minutes') WHERE id=?").run(unknown.body.command_id);
await poll();assert.equal(state(unknown.body.command_id).outcome,"unknown");
sql.exec("UPDATE mikrotik_agent_session_observations SET observed_at_ms=observed_at_ms-3600000");
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000004",session_uptime:"01:30:00"}]});
assert.equal(observed().incarnation,incarnation,"a heartbeat gap must not create an incarnation");
assert.equal((await enqueue({op:"pppoe-kick",session_id:"80000004"})).status,409);
for(const snapshot of [{active_sessions:[]},{active_sessions_complete:false,active_sessions:[]},{active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000004",session_uptime:"invalid"}]},{active_sessions_complete:true}]){
 await poll(snapshot);assert.equal(observed().incarnation,incarnation);assert.equal(observed().active,1);
}
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000004",session_uptime:"00:00:10"}]});
const rebootIncarnation=observed().incarnation;assert.notEqual(rebootIncarnation,incarnation,"same-ID uptime reset proves a new observed session");
assert.equal((await enqueue({op:"pppoe-kick",session_id:"80000004",session_incarnation:incarnation})).status,409,"stale browser selection cannot target the new incarnation");
const newKick=await enqueue({op:"pppoe-kick",session_id:"80000004"});assert.equal(newKick.status,202);
const newCommand=(await poll()).body.commands[0];assert.equal((await ack(receipt(unknownCommand))).body.accepted,0);
assert.equal((await ack(receipt(newCommand))).body.accepted,1);
await poll({active_sessions_complete:true,active_sessions:[]});assert.equal(observed().active,0);
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000004",session_uptime:"00:00:30"}]});
assert.notEqual(observed().incarnation,rebootIncarnation,"explicit complete absence then reconnect establishes a new session even if ID is reused");
const reconnect=await enqueue({op:"pppoe-kick",session_id:"80000004"});assert.equal(reconnect.status,202);
assert.equal((await ack(receipt((await poll()).body.commands[0]))).body.accepted,1);
const persisted=native(observed());
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000004",session_uptime:"00:00:45"}]});
assert.deepEqual(native(observed()),persisted,"unchanged sessions persist at most once per minute");
await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000005",session_uptime:"00:01:00"}]});
const refreshPending=await enqueue({op:"pppoe-kick",session_id:"80000005"});assert.equal(refreshPending.status,202);
const freshCommand=(await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"80000005",session_uptime:"00:01:15"}]})).body.commands[0];
assert.equal(freshCommand.session_uptime_seconds,75,"pending exact kick refreshes current snapshot before claim despite pacing");
assert.equal((await ack(receipt(freshCommand))).body.accepted,1);
for(const [duration,seconds] of [["8s",8],["6h15m57s",22557],["1w2d3h4m5s",788645],["3s500ms",3],["3.999s",3],["00:00:03.500",3]]){
 await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"duration-"+seconds,session_uptime:duration}]});
 assert.equal(observed().uptime_seconds,seconds,duration);
}
const durationSnapshot=native(observed());
for(const duration of ["","-1s","1m2h","NaNs","999999999999999999999w","1e3s"]){
 await poll({active_sessions_complete:true,active_sessions:[{name:"000123",session_id:"invalid-duration",session_uptime:duration}]});
 assert.deepEqual(native(observed()),durationSnapshot,"invalid duration cannot prove absence/reset");
}

// A claimed operation retains a final current staff/tenant/version fence.
for(const [change,restore] of [
 ["UPDATE staff SET is_active=0 WHERE id=1","UPDATE staff SET is_active=1 WHERE id=1"],
 ["INSERT INTO hrm_staff_account_controls VALUES(1,0,0)","DELETE FROM hrm_staff_account_controls"],
 ["INSERT INTO enterprise_staff_scopes VALUES(1,30,40)","DELETE FROM enterprise_staff_scopes"],
 ["UPDATE customers SET mikrotik_router_id=6","UPDATE customers SET mikrotik_router_id=5"],
 ["UPDATE reseller_wallet_installation SET tenant_id='other'","UPDATE reseller_wallet_installation SET tenant_id='fixture-tenant'"],
 ["INSERT INTO network_workspace_visibility VALUES('fixture-tenant','admin','[\"action.edit\"]')","DELETE FROM network_workspace_visibility"]
]){
 const queued=await enqueue();assert.equal(queued.status,202);
 sql.exec(change);assert.deepEqual((await poll()).body.commands,[],change);assert.equal(state(queued.body.command_id).outcome,"cancelled");sql.exec(restore);
 // Remapping reconciles independently changed intent onto the new router; clear
 // that generic fixture command after verifying the typed one was not sent.
 sql.exec("DELETE FROM mikrotik_agent_commands WHERE id NOT IN(SELECT command_id FROM mikrotik_agent_command_metadata)");
}
const negative=await completeMac();assert.equal((await ack({...negative.result,success:false,error:"selected pppoe profile is not in the latest profile sync"})).body.failed,1);
assert.equal(state(negative.command.id).outcome,"failed");assert.deepEqual((await poll()).body.commands,[]);assert.equal(state(negative.command.id).status,"failed","legacy profile recovery never replays a typed operation");
const pending=await enqueue();assert.equal(pending.status,202);
sql.exec("ALTER TABLE mikrotik_agent_session_observations RENAME TO fixture_unavailable_sessions");
assert.equal((await agent.mikrotikOperationReadiness(DB,5)).available,false);
assert.deepEqual((await poll()).body.commands,[],"partial migration never downgrades a typed command to an ordinary sync");
assert.equal(state(pending.body.command_id).status,"pending");
sql.exec("ALTER TABLE fixture_unavailable_sessions RENAME TO mikrotik_agent_session_observations");
assert.deepEqual((await poll({pppoe_operations_version:undefined})).body.commands,[]);assert.equal(state(pending.body.command_id).status,"pending","older agents never receive unsupported operations");
const resumed=(await poll()).body.commands[0];assert.equal(resumed.id,pending.body.command_id);assert.equal((await ack(receipt(resumed))).body.accepted,1);
assert.equal((await http("ack",{results:[]},"Bearer josmt_"+"b".repeat(64))).status,401);

// Complete inventory shares one generation across every existing workspace tab.
const inventory={version:1,complete:true,pppoe:[{name:"000123",profile:"0010",disabled:false,service:"pppoe",password:"never-store"}],hotspot:[{name:"192.0.2.2",profile:"default",disabled:true}],profile:[{name:"0010"}],pool:[{name:"0009"}],queue:[{name:"q1"}]};
const ingested=await workspace.recordMikrotikAgentInventory(DB,tenant,5,inventory);assert.equal(ingested.accepted,true);assert.equal(ingested.count,5);
const generation=()=>sql.prepare("SELECT generation FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=5").get(tenant).generation;
const rows=()=>sql.prepare("SELECT o.kind,o.name,o.profile,o.disabled FROM mikrotik_sync_objects o JOIN mikrotik_sync_snapshots s ON s.tenant_id=o.tenant_id AND s.router_id=o.router_id AND s.generation=o.generation ORDER BY o.kind,o.name").all();
assert.equal(rows().find(r=>r.kind==="pool").name,"0009");assert.equal(rows().find(r=>r.kind==="pppoe").name,"000123");assert.equal(JSON.stringify(rows()).includes("never-store"),false);
const firstGeneration=generation();assert.equal((await workspace.recordMikrotikAgentInventory(DB,tenant,5,inventory)).reason,"not_due");
sql.exec("UPDATE mikrotik_sync_snapshots SET collected_at=datetime('now','-6 minutes')");
for(const value of [{...inventory,complete:false},{...inventory,pool:undefined},{...inventory,version:"1"},{...inventory,pool:[{name:1}]},{...inventory,pool:[{name:"p"},{name:"p"}]},{...inventory,pppoe:[{name:"u",profile:"p",disabled:"false",service:"pppoe"}]},{...inventory,pool:Array.from({length:501},(_,i)=>({name:String(i)}))}]){
 assert.equal((await workspace.recordMikrotikAgentInventory(DB,tenant,5,value)).accepted,false);assert.equal(generation(),firstGeneration);
}
for(const family of ["pppoe","hotspot","profile","pool","queue"]){
 assert.equal((await workspace.recordMikrotikAgentInventory(DB,tenant,5,{...inventory,[family]:inventory[family][0]})).accepted,false,"Flattened "+family+" dictionary cannot replace a complete inventory list");
 assert.equal(generation(),firstGeneration);
}
assert.equal((await workspace.recordMikrotikAgentInventory(DB,"foreign",5,inventory)).accepted,false);
setting("network.collector.device.inventory.5","0");assert.equal((await workspace.recordMikrotikAgentInventory(DB,tenant,5,inventory)).accepted,false);setting("network.collector.device.inventory.5",null);
beforeBatch=()=>setting("network.collector.device.inventory.5","0");
assert.equal((await workspace.recordMikrotikAgentInventory(DB,tenant,5,inventory)).accepted,false,"device pause before final snapshot CAS wins");assert.equal(generation(),firstGeneration);setting("network.collector.device.inventory.5",null);
const empty={version:1,complete:true,pppoe:[],hotspot:[],profile:[],pool:[],queue:[]};
assert.equal((await workspace.recordMikrotikAgentInventory(DB,tenant,5,empty)).accepted,true);assert.equal(rows().length,0,"only a verified complete empty snapshot clears current rows");
sql.exec("UPDATE mikrotik_sync_snapshots SET collected_at=datetime('now','-6 minutes')");
const multipleInventory={...inventory};
for(const family of ["pppoe","hotspot","profile","pool","queue"])
 multipleInventory[family]=[inventory[family][0],{...inventory[family][0],name:inventory[family][0].name+"-second"}];
const multipleIngest=await workspace.recordMikrotikAgentInventory(DB,tenant,5,multipleInventory);
assert.equal(multipleIngest.accepted,true);assert.equal(multipleIngest.count,10);assert.equal(rows().length,10,"Every family preserves two separate objects rather than merged keys");

// Actual authenticated handler contracts for the zero/one/multiple rows emitted
// by indexed RouterOS appends. This is server verification, not a ROS emulator.
for(const [id,name,router] of [[101,"array-one",5],[102,"array-two",5],[103,"array-foreign",6]]){
 sql.prepare("INSERT INTO customers(id,username,protocol_type,mikrotik_router_id,package_id,updated_at,mikrotik_profile,status,billing_status,expire_date,branch_id,pop_id) VALUES(?,?,'pppoe',?,1,'2026-01-01 00:00:00','0010','active','active','2999-12-31',10,20)").run(id,name,router);
}
const plainCommand=customer=>Number(sql.prepare("INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status,attempt_count,claimed_at) VALUES(5,?,'sync','claimed',1,datetime('now'))").run(customer).lastInsertRowid);
const firstPlain=plainCommand(101),secondPlain=plainCommand(102);
assert.deepEqual((await http("ack",{results:[]})).body,{success:true,accepted:0,failed:0});
assert.equal(state(firstPlain).status,"claimed");assert.equal(state(secondPlain).status,"claimed","Zero results cannot acknowledge queued work");
// A ROS dictionary with bare underscore keys can serialize as boolean values.
// Existing ACK semantics must never count these as verified command receipts.
for(const body of [[false,false,false],{results:[false,false,false]},{results:[[false,false,false]]}]){
 const rejected=await http("ack",body);
 assert.equal(rejected.status,200);assert.deepEqual(rejected.body,{success:true,accepted:0,failed:0});
 assert.equal(state(firstPlain).status,"claimed");assert.equal(state(secondPlain).status,"claimed");
}
for(const body of [null,{},false,{results:"not-a-list"},{unexpected_results:[false,false,false]}]){
 const malformed=await http("ack",body);assert.equal(malformed.status,400);assert.equal(malformed.body.success,false);
 assert.equal(state(firstPlain).status,"claimed");assert.equal(state(secondPlain).status,"claimed","Malformed envelope leaves commands unacknowledged");
}
// User's 7.24.5 runtime object had these four fields; use this local command ID.
const oracleFlattened={enabled:true,id:7,online:false,success:true};
const flattened={...oracleFlattened,id:firstPlain};
assert.equal(Object.keys(flattened).length,4);
assert.deepEqual((await http("ack",{results:flattened})).body,{success:true,accepted:0,failed:0});
assert.equal(state(firstPlain).status,"claimed","A flattened dictionary cannot falsely complete an ACK");
const oneReceipt=await http("ack",{results:[flattened]});
assert.equal(oneReceipt.status,200);assert.deepEqual(oneReceipt.body,{success:true,accepted:1,failed:0});assert.equal(state(firstPlain).status,"completed");
assert.deepEqual((await http("ack",{results:[flattened]})).body,{success:true,accepted:0,failed:0},"An already completed ordinary command is not newly acknowledged");
// The legacy four-field ACK intentionally lacks username/profile evidence, so
// reconciliation has queued the current state. Claim that real follow-up rather
// than creating a second open command forbidden by the production index.
const thirdPlain=(await poll()).body.commands.find(command=>command.customer_id===101)?.id;
assert.ok(thirdPlain,"legacy ACK reconciliation remains deliverable");
const twoResults=[{id:thirdPlain,enabled:false,online:false,success:true,username:"array-one",profile:"0010"},{id:secondPlain,enabled:true,online:false,success:true,username:"array-two",profile:"0010"}];
const twoReceipt=await http("ack",{results:twoResults});
assert.equal(twoReceipt.status,200);assert.deepEqual(twoReceipt.body,{success:true,accepted:2,failed:0});
for(const result of twoResults)assert.equal(state(result.id).status,"completed");
assert.equal(twoReceipt.body.accepted+twoReceipt.body.failed,twoResults.length,"Receipt totals count rows, including distinct Disable and Enable results");
sql.exec("DELETE FROM mikrotik_agent_commands WHERE customer_id>=101");

const sessionRows=[{name:"array-one",session_id:"array-session-1",session_uptime:"00:10:00"},{name:"array-two",session_id:"array-session-2",session_uptime:"00:20:00"}];
const arraySessions=()=>native(sql.prepare("SELECT customer_id,session_id,uptime_seconds,active,incarnation FROM mikrotik_agent_session_observations WHERE tenant_id=? AND router_id=5 AND customer_id>=101 ORDER BY customer_id").all(tenant));
const connection=id=>sql.prepare("SELECT connection_status,last_session_id FROM customer_connection_state WHERE customer_id=?").get(id);
await poll({active_sessions_complete:true,active_sessions:sessionRows[0]});
assert.deepEqual(arraySessions(),[],"A flattened active row cannot verify a session or authorize a kick");
await poll({active_sessions_complete:true,active_sessions:[false,false,false]});
assert.deepEqual(arraySessions(),[],"Boolean rows from unquoted keys cannot establish exact-session identity");
await poll({active_sessions_complete:true,active_sessions:[sessionRows[0]]});
assert.equal(arraySessions().length,1);assert.equal(arraySessions()[0].active,1);assert.equal(arraySessions()[0].uptime_seconds,600);
assert.equal(connection(101).connection_status,"online");assert.equal(connection(101).last_session_id,"array-session-1");
await poll({active_sessions_complete:true,active_sessions:sessionRows});
assert.deepEqual(arraySessions().map(row=>[row.customer_id,row.session_id,row.uptime_seconds,row.active]),[[101,"array-session-1",600,1],[102,"array-session-2",1200,1]]);
const beforeFlattenedSnapshot=arraySessions();
await poll({active_sessions_complete:true,active_sessions:sessionRows[1]});
assert.deepEqual(arraySessions(),beforeFlattenedSnapshot,"Malformed dictionary cannot erase or replace verified exact-session evidence");
await poll({active_sessions_complete:true,active_sessions:[]});
assert.ok(arraySessions().every(row=>row.active===0));
assert.equal(connection(101).connection_status,"offline");assert.equal(connection(102).connection_status,"offline");
assert.equal(connection(103),undefined,"Complete lists remain scoped to the authenticated router");
assert.equal(sql.prepare("SELECT agent_version FROM mikrotik_router_agent_tokens WHERE router_id=5").get().agent_version,"1.23");

// Real authenticated batched ingestion. All fixtures are isolated SQLite data;
// no subscriber credentials, live network, router writes or paid services.
sql.exec(read("migrations/2026-12-02-mikrotik-agent-batch-sync.sql"));
sql.exec(read("migrations/2026-12-02-mikrotik-agent-batch-sync.sql"));
const cardMigration=read("migrations/2026-12-07-network-vendor-profiles.sql");
sql.exec(cardMigration.slice(cardMigration.indexOf("CREATE TABLE IF NOT EXISTS mikrotik_pppoe_card_samples")));
const batchCall=(sync_batch,extra={},authorization)=>http("poll",{agent_version:"1.24",pppoe_operations_version:1,sync_batch,...extra},authorization);
const allowNext=stream=>sql.prepare("UPDATE mikrotik_agent_sync_batches SET started_at_ms=started_at_ms-700000 WHERE stream=? AND completed_at_ms IS NOT NULL").run(stream);
const manifest=count=>({pppoe:count,hotspot:0,profile:0,pool:0,queue:0});
async function begin(stream,expected,extra={}){
 allowNext(stream);
 const response=await batchCall({version:1,stream,phase:"begin",expected},extra);
 assert.equal(response.status,200,JSON.stringify(response));
 assert.equal(response.body.commands,undefined,"begin cannot claim commands");
 const r=response.body.sync_batch;assert.equal(r.next_offset,0);assert.equal(r.complete,false);assert.match(r.generation,/^[a-f0-9-]{36}$/);
 return r.generation;
}
const page=(stream,generation,offset,rows,extra={},authorization)=>batchCall({version:1,stream,phase:"page",generation,offset,rows},extra,authorization);
const commit=(stream,generation,extra={})=>batchCall({version:1,stream,phase:"commit",generation},extra);
const card=()=>native(sql.prepare("SELECT total,online,offline,disabled FROM mikrotik_pppoe_card_samples WHERE tenant_id=? AND router_id=5").get(tenant));
const stagedCount=()=>sql.prepare("SELECT count(*) n FROM mikrotik_agent_sync_pages").get().n;
const allConnections=()=>native(sql.prepare("SELECT * FROM customer_connection_state ORDER BY customer_id").all());
const allIncarnations=()=>native(sql.prepare("SELECT * FROM mikrotik_agent_session_observations ORDER BY customer_id").all());

// Exercise the real cooldown without begin()'s deliberate fixture time advance.
// Ordinary authenticated heartbeat writes remain allowed; snapshots, sessions
// and queued commands must stay exactly as they were before either response.
const batchState=()=>native([
 sql.prepare("SELECT * FROM mikrotik_agent_sync_batches ORDER BY tenant_id,router_id,stream").all(),
 sql.prepare("SELECT * FROM mikrotik_agent_sync_pages ORDER BY tenant_id,router_id,stream,generation,page_offset").all(),
 sql.prepare("SELECT * FROM mikrotik_sync_snapshots ORDER BY tenant_id,router_id").all(),
 sql.prepare("SELECT * FROM mikrotik_sync_objects ORDER BY tenant_id,router_id,kind,name").all(),
 sql.prepare("SELECT * FROM mikrotik_pppoe_card_samples ORDER BY tenant_id,router_id").all(),
 sql.prepare("SELECT * FROM mikrotik_agent_commands ORDER BY id").all(),
 sql.prepare("SELECT * FROM mikrotik_agent_command_metadata ORDER BY command_id").all(),
 allConnections(),allIncarnations()
]);
async function verifyBatchDeferral(stream,expected){
 const pending=Number(sql.prepare("INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(5,101,'sync','pending')").run().lastInsertRowid);
 const before=batchState(),request={version:1,stream,phase:"begin",expected};
 for(const optIn of [undefined,false]){
  const response=await batchCall({...request,...(optIn===undefined?{}:{defer_if_not_due:optIn})});
  assert.equal(response.status,429,"legacy and explicit false retain the original cooldown rejection");
  assert.deepEqual(response.body,{success:false,error:"Complete snapshot is not due yet."});
  assert.ok(Number(response.headers["retry-after"])>0&&Number(response.headers["retry-after"])<=(stream==="inventory"?300:30));
  assert.deepEqual(batchState(),before,"cooldown rejection never replaces complete data or claims work");
 }
 const response=await batchCall({...request,defer_if_not_due:true});
 assert.equal(response.status,200,JSON.stringify(response));
 assert.deepEqual(Object.keys(response.body).sort(),["success","sync_batch_deferred"]);
 const deferred=response.body.sync_batch_deferred;
 assert.deepEqual(Object.keys(deferred).sort(),["phase","reason","retry_after_seconds","stream","version"]);
 assert.equal(response.body.success,true);assert.equal(deferred.version,1);assert.equal(deferred.stream,stream);assert.equal(deferred.phase,"begin");
 assert.equal(deferred.reason,"snapshot_not_due");
 assert.ok(Number.isInteger(deferred.retry_after_seconds)&&deferred.retry_after_seconds>0&&deferred.retry_after_seconds<=(stream==="inventory"?300:30));
 assert.equal(response.headers["retry-after"],String(deferred.retry_after_seconds));
 assert.equal(response.headers["cache-control"],"no-store");
 assert.deepEqual(batchState(),before,"deferral has no generation, completion, inventory, session or command side effects");
 assert.equal(state(pending).status,"pending","server cooldown cannot dispatch a queued command");
 for(const invalid of [null,0,1,"true","false",[],{}]){
  assert.equal((await batchCall({...request,defer_if_not_due:invalid})).status,400,"deferral requires a typed boolean");
  assert.deepEqual(batchState(),before);
 }
 for(const phase of ["page","commit"])
  assert.equal((await batchCall({...request,phase,defer_if_not_due:true})).status,400,"deferral is only available before an upload begins");
 assert.equal((await batchCall({...request,expected:{},defer_if_not_due:true})).status,400,"deferral does not waive the complete typed manifest");
 assert.equal((await batchCall({...request,defer_if_not_due:true},{},"Bearer josmt_"+"b".repeat(64))).status,401,"an invalid token never receives another router's cooldown");
 const foreign=await batchProtocol.handleMikrotikAgentBatch(env,6,hash,{...request,defer_if_not_due:true},300,()=>null);
 assert.equal(foreign.response.status,403,"a router's token cannot read a different router's cooldown");
 assert.equal((await foreign.response.json()).sync_batch_deferred,undefined);
 featureOn=false;
 assert.equal((await batchCall({...request,defer_if_not_due:true})).status,403,"disabled workspace denies deferral before reading prior capture");
 featureOn=true;
 if(stream==="inventory"){
  setting("network.collector.device.inventory.5","0");
  assert.equal((await batchCall({...request,defer_if_not_due:true})).status,403,"disabled discovery cannot receive a successful deferral");
  setting("network.collector.device.inventory.5",null);
 }
 assert.deepEqual(batchState(),before,"all invalid or unauthorized requests leave the completed generation intact");
 sql.prepare("DELETE FROM mikrotik_agent_commands WHERE id=?").run(pending);
 allowNext(stream);
 const resumed=await batchCall({...request,defer_if_not_due:true});
 assert.equal(resumed.status,200);assert.equal(resumed.body.sync_batch_deferred,undefined,"an elapsed cooldown starts a real generation");
 assert.equal(resumed.body.sync_batch.phase,"begin");assert.equal(resumed.body.sync_batch.complete,false);assert.equal(resumed.body.sync_batch.next_offset,0);
 assert.equal(resumed.body.commands,undefined);assert.match(resumed.body.sync_batch.generation,/^[a-f0-9-]{36}$/);
}

const summary={version:1,complete:true,total:5201,online:4000,disabled:201};
const beforeSummary=allConnections(),beforeSummarySessions=allIncarnations();
let upload=await begin("inventory",manifest(1),{pppoe_summary:summary});
assert.equal(sql.prepare("SELECT total_pppoe FROM mikrotik_agent_pppoe_summaries").get().total_pppoe,5201);
assert.deepEqual(allConnections(),beforeSummary);assert.deepEqual(allIncarnations(),beforeSummarySessions,"aggregate-only receipt never grants exact-session evidence");
for(const invalid of [{...summary,total:"5201"},{...summary,complete:false},{...summary,version:"1"},{...summary,online:5202},{...summary,disabled:-1},{...summary,total:10000001},{...summary,online:1.5}])
 assert.equal((await poll({pppoe_summary:invalid})).status,400);
const initialPublished=generation(),initialRows=rows();
const oneInventory={kind:"pppoe",name:"batch-one",profile:"default",disabled:false,service:"pppoe",password:"never-store-batch"};
assert.equal((await page("inventory",upload,1,[oneInventory])).status,409,"out-of-order page rejected");
assert.equal((await commit("inventory",upload)).status,409,"missing page cannot publish");
assert.equal(generation(),initialPublished);assert.deepEqual(rows(),initialRows);
assert.equal((await page("inventory",upload,0,[oneInventory])).status,200);
const countAfterPage=stagedCount();
assert.equal((await page("inventory",upload,0,[oneInventory])).status,200);assert.equal(stagedCount(),countAfterPage,"identical page replay has no second write");
assert.equal((await page("inventory",upload,0,[{...oneInventory,name:"changed"}])).status,409);
assert.equal(generation(),initialPublished,"all received pages still require explicit commit");
assert.equal((await commit("inventory",upload)).status,200);assert.equal(generation(),upload);
assert.equal(JSON.stringify(sql.prepare("SELECT payload_json FROM mikrotik_agent_sync_pages").all()).includes("never-store-batch"),false);
assert.deepEqual(card(),{total:1,online:null,offline:null,disabled:0},"unverified active aggregate is never joined into detail counts");
assert.equal((await commit("inventory",upload)).body.commands,undefined,"commit receipt replay cannot claim another command");
await verifyBatchDeferral("inventory",manifest(1));

// Every failure leaves the last complete inventory and all connection state.
upload=await begin("inventory",manifest(2));
await page("inventory",upload,0,[oneInventory]);
assert.equal((await page("inventory",upload,1,[oneInventory])).status,200);
assert.equal((await commit("inventory",upload)).status,409,"cross-page duplicate identity cannot pass complete row counts");
assert.equal(rows().length,1);
upload=await begin("inventory",manifest(1));
await page("inventory",upload,0,[oneInventory]);
sql.prepare("UPDATE mikrotik_agent_sync_batches SET expires_at_ms=? WHERE generation=?").run(Date.now()-1,upload);
assert.equal((await commit("inventory",upload)).status,409);
upload=await begin("inventory",manifest(1));
await page("inventory",upload,0,[oneInventory]);
const superseding=await begin("inventory",manifest(1));
assert.equal((await commit("inventory",upload)).status,409,"a newer begin fences older uploads");
assert.equal((await page("inventory",superseding,0,[oneInventory],{active_sessions:[]})).status,400,"batch/legacy mix cannot infer offline state");
const huge={...oneInventory,name:"界".repeat(255)};
assert.equal((await page("inventory",superseding,0,Array.from({length:100},(_,i)=>({...huge,name:huge.name.slice(0,250)+i})))).status,413,"request cap is UTF-8 bytes, not code units");
assert.equal((await page("inventory",superseding,0,Array.from({length:201},()=>oneInventory))).status,400);
setting("network.collector.device.inventory.5","0");
assert.equal((await page("inventory",superseding,0,[oneInventory])).status,403);setting("network.collector.device.inventory.5",null);
sql.prepare("INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation) VALUES('foreign',5,'Core','[]',1,'fixture')").run();
assert.equal((await commit("inventory",superseding)).status,403);sql.exec("DELETE FROM mikrotik_managed_routers");
assert.equal((await page("inventory",superseding,0,[oneInventory],{},"Bearer josmt_"+"b".repeat(64))).status,401);
await page("inventory",superseding,0,[oneInventory]);
const beforeAtomic=generation(),beforeAtomicRows=rows();
failStatement=query=>query.includes("INSERT INTO mikrotik_sync_objects");
await assert.rejects(()=>commit("inventory",superseding),/fixture injected SQL failure/);
assert.equal(generation(),beforeAtomic);assert.deepEqual(rows(),beforeAtomicRows);
assert.equal(sql.prepare("SELECT completed_at_ms FROM mikrotik_agent_sync_batches WHERE generation=?").get(superseding).completed_at_ms,null,"publication transaction rolls back its completion gate");

// 5,201 local accounts; 5,100 active sessions include duplicate and RADIUS-only
// names. Counts remain local distinct accounts, and list publication is complete.
const largeInventory=Array.from({length:5201},(_,i)=>({kind:"pppoe",name:"batch-user-"+String(i).padStart(5,"0"),profile:"default",disabled:i<201,service:i%2?"pppoe":"any"}));
sql.exec("BEGIN");
const insertCustomer=sql.prepare("INSERT INTO customers(id,username,protocol_type,mikrotik_router_id,package_id,updated_at,mikrotik_profile,status,billing_status,expire_date,branch_id,pop_id) VALUES(?,?,'pppoe',5,1,'2026-01-01 00:00:00','0010','active','active','2999-12-31',10,20)");
for(let i=0;i<largeInventory.length;i++)insertCustomer.run(1000+i,largeInventory[i].name);
sql.exec("COMMIT");
upload=await begin("inventory",manifest(largeInventory.length));
for(let offset=0;offset<largeInventory.length;offset+=200){
 const response=await page("inventory",upload,offset,largeInventory.slice(offset,offset+200));
 assert.equal(response.status,200,JSON.stringify(response));assert.equal(response.body.commands,undefined);
 assert.equal(response.body.sync_batch.next_offset,Math.min(offset+200,largeInventory.length));assert.equal(generation(),beforeAtomic);
}
assert.equal((await commit("inventory",upload)).status,200);assert.equal(rows().length,5201);assert.equal(card().total,5201);assert.equal(card().disabled,201);
const largeSessions=[...largeInventory.slice(0,4000).map((r,i)=>({name:r.name,session_id:"B"+i,session_uptime:"01:00:00"})),
 ...Array.from({length:1000},(_,i)=>({name:"radius-only-"+i,session_id:"R"+i,session_uptime:"00:20:00"})),
 ...largeInventory.slice(0,100).map((r,i)=>({name:r.name,session_id:"D"+i,session_uptime:"00:10:00"}))];
const beforeLargeSessions=allConnections(),beforeLargeProof=allIncarnations();
upload=await begin("sessions",{sessions:largeSessions.length},{pppoe_summary:summary});
for(let offset=0;offset<largeSessions.length;offset+=200){
 const response=await page("sessions",upload,offset,largeSessions.slice(offset,offset+200));assert.equal(response.status,200,JSON.stringify(response));
 assert.deepEqual(allConnections(),beforeLargeSessions);assert.deepEqual(allIncarnations(),beforeLargeProof,"pages never mark anybody online/offline or mint a Kick incarnation");
}
assert.equal((await commit("sessions",upload)).status,200);
assert.deepEqual(card(),{total:5201,online:4000,offline:1201,disabled:201});
assert.equal(sql.prepare("SELECT count(*) n FROM customer_connection_state WHERE customer_id>=1000 AND connection_status='online'").get().n,4000);
assert.equal(sql.prepare("SELECT count(*) n FROM customer_connection_state WHERE customer_id>=1000 AND connection_status='offline'").get().n,1201);
assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_session_observations WHERE customer_id>=1000 AND active=1").get().n,3900,"ambiguous duplicate usernames do not get exact-session Kick authority");
assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_sync_pages WHERE stream='sessions'").get().n,26,"bounded JSON pages avoid one staging DB row per subscriber");
assert.equal(connection(103),undefined,"the large snapshot cannot affect a foreign router's customer");
await verifyBatchDeferral("sessions",{sessions:largeSessions.length});

// Empty session/inventory sets are legitimate only after their explicit commit.
const previousSessionCount=sql.prepare("SELECT count(*) n FROM customer_connection_state WHERE connection_status='online'").get().n;
upload=await begin("sessions",{sessions:0});assert.ok(previousSessionCount>0);
assert.equal(sql.prepare("SELECT count(*) n FROM customer_connection_state WHERE connection_status='online'").get().n,previousSessionCount);
assert.equal((await commit("sessions",upload)).status,200);assert.equal(card().online,0);assert.equal(card().offline,5201);
upload=await begin("inventory",manifest(0));assert.equal(rows().length,5201);
assert.equal((await commit("inventory",upload)).status,200);assert.equal(rows().length,0);assert.deepEqual(card(),{total:0,online:0,offline:0,disabled:0});
assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_sync_objects WHERE router_id=5").get().n,0,"stale cache generations are cleaned only with the atomic publication");

// Current authority is checked again inside the page/publication transaction.
upload=await begin("inventory",manifest(1));
const newToken="josmt_"+"c".repeat(64),newHash=createHash("sha256").update(newToken).digest("hex");
sql.prepare("UPDATE mikrotik_router_agent_tokens SET token_hash=? WHERE router_id=5").run(newHash);
assert.equal((await page("inventory",upload,0,[oneInventory])).status,401);
assert.equal((await page("inventory",upload,0,[oneInventory],{},"Bearer "+newToken)).status,409,"new valid token cannot resume another token's staged capture");
sql.prepare("UPDATE mikrotik_router_agent_tokens SET token_hash=? WHERE router_id=5").run(hash);
const raceAt=(pattern,change)=>{const hook=statements=>{if(statements.some(s=>s.query.includes(pattern)))change();else beforeBatch=hook;};beforeBatch=hook;};
raceAt("INSERT INTO mikrotik_agent_sync_pages",()=>setting("network.collector.device.inventory.5","0"));
assert.equal((await page("inventory",upload,0,[oneInventory])).status,409);setting("network.collector.device.inventory.5",null);
assert.equal(sql.prepare("SELECT next_offset FROM mikrotik_agent_sync_batches WHERE generation=?").get(upload).next_offset,0);
assert.equal((await page("inventory",upload,0,[oneInventory])).status,200);
const beforeRace=generation();
raceAt("SET completed_at_ms",()=>setting("network.collector.device.inventory.5","0"));
assert.equal((await commit("inventory",upload)).status,409);assert.equal(generation(),beforeRace);setting("network.collector.device.inventory.5",null);
raceAt("SET completed_at_ms",()=>sql.prepare("UPDATE mikrotik_sync_snapshots SET generation='newer-direct-snapshot' WHERE router_id=5").run());
assert.equal((await commit("inventory",upload)).status,409);assert.equal(generation(),"newer-direct-snapshot","direct discovery completion supersedes an older staging base");
sql.prepare("UPDATE mikrotik_sync_snapshots SET generation=? WHERE router_id=5").run(beforeRace);
raceAt("SET completed_at_ms",()=>sql.prepare("UPDATE mikrotik_agent_sync_batches SET expires_at_ms=? WHERE generation=?").run(Date.now()-10,upload));
assert.equal((await commit("inventory",upload)).status,409,"expiry is rechecked against the database transaction clock, not only a prior request read");

// A complete page retry also retains literal numeric/Unicode names; normalized
// staging does not duplicate long usernames and unexpectedly exceed 48 KiB.
upload=await begin("sessions",{sessions:120});
const unicodeRows=Array.from({length:120},(_,i)=>({name:"界".repeat(90)+i,session_id:"U"+i,session_uptime:"00:01:00"}));
assert.equal((await page("sessions",upload,0,unicodeRows)).status,200);
assert.equal((await commit("sessions",upload)).status,200);
assert.equal(sql.prepare("SELECT max(byte_count) bytes FROM mikrotik_agent_sync_pages WHERE stream='sessions'").get().bytes<48000,true);
for(const [count,length,letter] of [[200,120,"a"],[100,255,"b"],[40,255,"界"]]){
 const wide=Array.from({length:count},(_,i)=>({name:letter.repeat(length-4)+String(i).padStart(4,"0"),session_id:"W"+i,session_uptime:"00:01:00"}));
 upload=await begin("sessions",{sessions:count});
 const wire={agent_version:"1.24",pppoe_operations_version:1,sync_batch:{version:1,stream:"sessions",phase:"page",generation:upload,offset:0,rows:wide}};
 assert.ok(new TextEncoder().encode(JSON.stringify(wire)).byteLength<48000,"maximum-length fixture is valid on the wire");
 assert.equal((await page("sessions",upload,0,wide)).status,200,"valid wire-sized ASCII/multibyte pages remain below normalized storage limit");
 assert.equal((await commit("sessions",upload)).status,200);
}

// A newer ACK is authoritative over a capture begun earlier, including the
// conservative same-second fence used by ordinary ACK timestamps.
insertCustomer.run(7000,"batch-kick");
const sessionFor=(uptime="00:01:00",id="BATCH-KICK")=>({name:"batch-kick",session_id:id,session_uptime:uptime});
const proofFor=()=>native(sql.prepare("SELECT * FROM mikrotik_agent_session_observations WHERE customer_id=7000").get());
async function captureOne(row=sessionFor()){
 const id=await begin("sessions",{sessions:1});assert.equal((await page("sessions",id,0,[row])).status,200);
 const response=await commit("sessions",id);assert.equal(response.status,200,JSON.stringify(response));return response;
}
await captureOne();const originalIncarnation=proofFor().incarnation;
let kicked=await enqueue({op:"pppoe-kick",customer_id:7000,expected_version:0,session_id:"BATCH-KICK",session_incarnation:originalIncarnation});
assert.equal(kicked.status,202,JSON.stringify(kicked));
const deferred=await poll({defer_operations:true});assert.equal(deferred.body.commands.some(c=>c.id===kicked.body.command_id),false);
assert.equal(state(kicked.body.command_id).status,"pending");assert.equal(sql.prepare("SELECT value FROM settings WHERE key='mikrotik.agent.operations.5'").get().value,"1","deferral never downgrades capability");
env.COLLECTOR_TELEMETRY_MODE="receiver-v1";
env.COLLECTOR_SESSION_PAGE_MIRROR="1";
assert.equal(await agent.operationsTestOnly.claimAgentOperation(env,5,hash,true),null);
assert.equal(state(kicked.body.command_id).status,"pending");
assert.equal(receiverKickLookups.length,1);
assert.equal(receiverKickLookups[0].router,5);
assert.equal(receiverKickLookups[0].username,"batch-kick");
assert.equal(receiverKickLookups[0].session,"BATCH-KICK");
receiverKickUptime=75;
const delivered=await captureOne(sessionFor("00:01:15"));
assert.equal(receiverKickLookups.at(-1).generation,delivered.body.sync_batch.generation);
receiverKickUptime=null;
receiverPages.length=0;
receiverCards.length=0;
receiverMembership.length=0;
delete env.COLLECTOR_SESSION_PAGE_MIRROR;
delete env.COLLECTOR_TELEMETRY_MODE;
const exact=delivered.body.commands.find(c=>c.id===kicked.body.command_id);assert.ok(exact);assert.equal(exact.session_uptime_seconds,75);
assert.equal(proofFor().incarnation,originalIncarnation,"continuous same session retains incarnation while fresh capture supplies dispatch uptime");
assert.equal((await ack({...receipt(exact),session_uptime_seconds:60})).body.accepted,0,"stale captured uptime cannot produce a verified receipt");
assert.equal((await ack(receipt(exact))).body.accepted,1);
assert.equal((await commit("sessions",delivered.body.sync_batch.generation)).body.commands,undefined,"commit retry cannot replay the completed exact kick");
await captureOne(sessionFor("00:00:02"));assert.notEqual(proofFor().incarnation,originalIncarnation,"uptime reset creates a new incarnation");
const resetIncarnation=proofFor().incarnation;
upload=await begin("sessions",{sessions:1});await page("sessions",upload,0,[sessionFor("00:00:04")]);
sql.prepare("UPDATE customer_connection_state SET connection_status='online',last_session_id='NEWER-ACK',last_checked_at=datetime('now','+1 second') WHERE customer_id=7000").run();
sql.prepare("UPDATE mikrotik_agent_session_observations SET session_id='NEWER-ACK',observed_at_ms=?,uptime_seconds=10 WHERE customer_id=7000").run(Date.now()+1000);
assert.equal((await commit("sessions",upload)).status,200);assert.equal(connection(7000).last_session_id,"NEWER-ACK");assert.equal(proofFor().session_id,"NEWER-ACK");
sql.prepare("UPDATE mikrotik_agent_session_observations SET observed_at_ms=?,session_id='BATCH-KICK' WHERE customer_id=7000").run(Date.now()-1000);
sql.prepare("UPDATE customers SET mikrotik_router_id=6 WHERE id=7000").run();
await captureOne(sessionFor("00:00:05"));assert.equal(proofFor().active,0,"swapped mapping invalidates old router's exact-session proof");
sql.prepare("UPDATE customers SET mikrotik_router_id=5 WHERE id=7000").run();
await captureOne(sessionFor("00:00:06","BATCH-RECONNECTED"));assert.notEqual(proofFor().incarnation,resetIncarnation);

// New-secret default fallback certifies actual profile, not requested package.
sql.prepare("UPDATE customers SET mikrotik_profile=NULL,package_id=NULL WHERE id=7000").run();
sql.prepare("INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(5,7000,'sync','pending')").run();
const fallbackCommand=(await poll({agent_version:"1.24",defer_operations:true})).body.commands.find(c=>c.customer_id===7000);
assert.ok(fallbackCommand);assert.equal(fallbackCommand.profile,"");assert.match(fallbackCommand.profile_warning,/existing valid router profile.*new secret.*verified default/);
const fallbackReceipt={id:fallbackCommand.id,username:"batch-kick",enabled:true,online:false,success:true,profile:"default",profile_synced:false,profile_warning:"pppoe_profile_default_fallback"};
for(const invalid of [{...fallbackReceipt,profile_synced:true},{...fallbackReceipt,profile:"requested-profile"},{...fallbackReceipt,profile_synced:"false"},{...fallbackReceipt,success:"true"}]){
 const response=await ack(invalid);assert.equal(response.body.accepted,0);assert.equal(state(fallbackCommand.id).status,"claimed");
}
assert.equal((await ack(fallbackReceipt)).body.accepted,1);
assert.equal(sql.prepare("SELECT profile_name FROM customer_mikrotik_agent_state WHERE customer_id=7000").get().profile_name,"default");
const fallbackAudit=JSON.parse(sql.prepare("SELECT changes_json FROM customer_audit_logs WHERE customer_id=7000 AND action='mikrotik-agent-sync' ORDER BY id DESC LIMIT 1").get().changes_json);
assert.equal(fallbackAudit.profile_synced,false);assert.equal(fallbackAudit.profile_name,"default");
assert.equal(sql.prepare("SELECT mikrotik_profile FROM customers WHERE id=7000").get().mikrotik_profile,null,"fallback never rewrites the requested customer package/profile");
const failedFallbackId=plainCommand(7000);
const failedFallback=await ack({...fallbackReceipt,id:failedFallbackId,success:false,error:"pppoe_router_action_failed"});
assert.equal(failedFallback.status,200);assert.equal(failedFallback.body.failed,1);assert.equal(state(failedFallbackId).status,"failed");
assert.match(state(failedFallbackId).last_error,/pppoe_router_action_failed/);
assert.equal(sql.prepare("SELECT last_command_id FROM customer_mikrotik_agent_state WHERE customer_id=7000").get().last_command_id,fallbackCommand.id,"failed default add/readback cannot become a successful observed profile change");
assert.ok(maxBatchStatements<20,"large snapshots use a bounded number of set-based SQL statements, not one prepared statement per customer");

// Production enforces one open command per router/customer. Repeated historical
// profile failures must not make an authenticated poll collide with that index,
// replace current work, or revive older commands after a newer one completes.
for(const id of [8001,8002,8003,8004,8005])insertCustomer.run(id,"profile-recovery-"+id);
const profileError="Selected PPPoE profile is not in the latest profile sync";
const historical=(customer,status="failed",error=profileError)=>Number(sql.prepare("INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status,attempt_count,completed_at,last_error) VALUES(5,?,'sync',?,1,datetime('now'),?)").run(customer,status,error).lastInsertRowid);
const repeatedHistory=Array.from({length:10},()=>historical(8001));
const busyHistory=historical(8002),busyCurrent=historical(8002,"pending",null);
const completedHistory=historical(8003),completedCurrent=historical(8003,"completed",null);
const unrelatedHistory=historical(8004),unrelatedCurrent=historical(8004,"failed","pppoe_router_action_failed");
const olderClaim=historical(8005,"claimed",null),newerFailed=historical(8005);
sql.prepare("UPDATE mikrotik_agent_commands SET claimed_at=datetime('now'),completed_at=NULL WHERE id=?").run(olderClaim);
const recoveryRows=()=>native(sql.prepare("SELECT id,customer_id,status,claimed_at,completed_at,last_error FROM mikrotik_agent_commands WHERE customer_id BETWEEN 8001 AND 8005 ORDER BY id").all());
const beforeRecovery=recoveryRows();
sql.prepare("INSERT INTO router_maintenance_policies(tenant_id,router_id,paused) VALUES(?,5,1)").run(tenant);
assert.equal((await http("poll",{agent_version:"1.24"},"Bearer invalid")).status,401);
assert.deepEqual(recoveryRows(),beforeRecovery,"unauthenticated requests cannot recover history");
assert.equal((await poll({agent_version:"1.3"})).status,200);
assert.deepEqual(recoveryRows(),beforeRecovery,"old agents cannot recover profile-warning commands");
const recoveryPoll=await poll({agent_version:"1.24"});
assert.equal(recoveryPoll.status,200,"ten failed profile commands must not violate the real unique queue index");
assert.equal(recoveryPoll.body.commands.length,0,"paused router does not dispatch recovered work");
const recoveredId=repeatedHistory.at(-1);
assert.equal(state(recoveredId).status,"pending");
for(const id of repeatedHistory.slice(0,-1))assert.equal(state(id).status,"failed","only the latest command can recover");
for(const id of [busyHistory,completedHistory,unrelatedHistory])assert.equal(state(id).status,"failed","newer current or terminal work supersedes old failures");
assert.equal(state(busyCurrent).status,"pending");assert.equal(state(completedCurrent).status,"completed");
assert.equal(state(unrelatedCurrent).last_error,"pppoe_router_action_failed");
assert.equal(state(olderClaim).status,"claimed");assert.equal(state(newerFailed).status,"failed","an older in-flight command also prevents recovery from creating another open command");
const recoveredRows=recoveryRows();assert.equal((await poll({agent_version:"1.24"})).status,200);assert.deepEqual(recoveryRows(),recoveredRows,"repeated polls do not revive additional history");
sql.prepare("DELETE FROM router_maintenance_policies WHERE tenant_id=? AND router_id=5").run(tenant);
const recoveredCommand=(await poll({agent_version:"1.24"})).body.commands[0];
assert.equal(recoveredCommand.id,recoveredId);assert.equal((await ack(receipt(recoveredCommand))).body.accepted,1);
const currentCommand=(await poll({agent_version:"1.24"})).body.commands[0];assert.equal(currentCommand.id,busyCurrent);assert.equal((await ack(receipt(currentCommand))).body.accepted,1);
assert.equal((await poll({agent_version:"1.24"})).body.commands.length,0,"successful latest receipts cannot replay superseded failures");
for(const id of [...repeatedHistory.slice(0,-1),busyHistory,completedHistory,unrelatedHistory,newerFailed])assert.equal(state(id).status,"failed");

const legacyCard=card();
env.COLLECTOR_TELEMETRY_MODE="receiver-v1";
const stagedInventory=await begin("inventory",manifest(1));
assert.equal((await page("inventory",stagedInventory,0,[{kind:"pppoe",name:"receiver-only-account",profile:"default",disabled:false,service:"pppoe"}])).status,200);
failReceiverCard=true;
assert.equal((await commit("inventory",stagedInventory)).status,503);
assert.deepEqual(card(),legacyCard);
failReceiverCard=false;
assert.equal((await commit("inventory",stagedInventory)).status,200);
assert.equal(receiverCards.length,1);
assert.equal(receiverCards[0].family,"pppoe_card");
assert.equal(receiverCards[0].source,"router:5");
assert.equal(receiverCards[0].payload.generation,stagedInventory);
assert.equal(receiverCards[0].payload.total,1);
assert.deepEqual(card(),legacyCard);
const previousSummary=native(sql.prepare("SELECT * FROM mikrotik_agent_pppoe_summaries WHERE router_id=5").all());
assert.equal(await batchProtocol.recordMikrotikAgentSummary(env,5,hash,{version:1,complete:true,total:8,online:3,disabled:1}),true);
assert.deepEqual(native(sql.prepare("SELECT * FROM mikrotik_agent_pppoe_summaries WHERE router_id=5").all()),previousSummary);
const localSummary=receiverCards.at(-1);
assert.equal(localSummary.family,"pppoe_summary");
assert.equal(localSummary.payload.total_pppoe,8);
assert.equal(localSummary.payload.active_pppoe,3);
assert.equal(localSummary.payload.agent_key_fingerprint,createHash("sha256").update(hash).digest("hex"));
env.COLLECTOR_SESSION_PAGE_MIRROR="1";
const mirrored=await begin("sessions",{sessions:1});
const mirrorRow={name:"receiver-session-user",session_id:"mirrored-1",session_uptime:"1m"};
failReceiverPage=true;
assert.equal((await page("sessions",mirrored,0,[mirrorRow])).status,503);
assert.equal(sql.prepare("SELECT next_offset FROM mikrotik_agent_sync_batches WHERE generation=?").get(mirrored).next_offset,0);
failReceiverPage=false;
assert.equal((await page("sessions",mirrored,0,[mirrorRow])).status,200);
assert.equal((await commit("sessions",mirrored)).status,200);
assert.equal(receiverPages.length,3);
assert.equal(receiverPages[0].page.offset,0);
assert.equal(receiverPages[0].page.rows[0].session_id,"mirrored-1");
assert.equal(receiverPages[1].page,undefined);
assert.equal(receiverPages[1].generation,mirrored);
assert.equal(receiverPages[1].validateOnly,true);
assert.equal(receiverPages[2].validateOnly,false);
assert.deepEqual(receiverMembership,[{router:5,generation:mirrored,names:["receiver-only-account"]}]);
assert.equal(receiverCards.at(-1).payload.online,1);
assert.equal(receiverCards.at(-1).payload.offline,0);
env.COLLECTOR_SESSION_PAGE_STORAGE="receiver";
const pagesBeforeReceiverOnly=stagedCount();
const localGeneration=await begin("sessions",{sessions:1});
assert.equal((await page("sessions",localGeneration,0,[mirrorRow])).status,200);
assert.equal(stagedCount(),pagesBeforeReceiverOnly,"receiver-only stage does not insert or prune D1 page rows");
assert.equal((await commit("sessions",localGeneration)).status,200);
assert.equal(stagedCount(),pagesBeforeReceiverOnly,"receiver-only commit does not use D1 page storage");
assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_sync_pages WHERE generation=?").get(localGeneration).n,0);
insertCustomer.run(7999,"receiver-session-user");
customerSessionFixture={
 customer:7999,username:"receiver-session-user",session_id:"mirrored-1",incarnation:"a".repeat(32),
 uptime_seconds:60,generation:localGeneration,
 observed_at_ms:sql.prepare("SELECT published_at_ms FROM mikrotik_agent_sync_batches WHERE generation=?").get(localGeneration).published_at_ms,
};
assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_session_observations WHERE customer_id=7999").get().n,0);
const receiverKick=await enqueue({op:"pppoe-kick",customer_id:7999,expected_version:0,
 session_id:customerSessionFixture.session_id,session_incarnation:customerSessionFixture.incarnation});
assert.equal(receiverKick.status,202,JSON.stringify(receiverKick));
const verifiedReceiverClaim=await agent.operationsTestOnly.claimAgentOperation(env,5,hash,true);
assert.equal(verifiedReceiverClaim?.command_id,receiverKick.body.command_id);
assert.equal(verifiedReceiverClaim?.session_uptime_seconds,60);
assert.ok(receiverReservation,"receiver must reserve the request before D1 records dispatch");
delete env.COLLECTOR_SESSION_PAGE_STORAGE;
delete env.COLLECTOR_SESSION_PAGE_MIRROR;
delete env.COLLECTOR_TELEMETRY_MODE;

console.log("PASS canonical Router Agent operations: strict explicit MAC/unbind, exact one-shot kick, atomic receipts, duplicate/stale/token/scope fences, old-agent compatibility, zero/one/multiple nested ACK/session/inventory rows, flattened-dictionary rejection and pause CAS; RouterOS execution remains unverified");
console.log("PASS Agent batch protocol: 5,201 accounts/5,100 sessions, typed display-only summary, bounded byte/row pages, idempotent retries, complete atomic publication, rollback, stale/tenant/token/pause fences, and no partial-page offline or Kick authority");
console.log("PASS batch races and fallback: token rotation, transaction-time policy/collection fences, newer ACK preservation, current mapping/incarnation continuity, exact fresh-uptime Kick receipt, capability-preserving deferral, and truthful verified-default profile ACK");
console.log("PASS profile recovery: real one-open-command index, ten failed historical commands, authenticated capability gate, current pending/terminal preservation, and no replay after verified completion");
