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
const agent=load("workers/lib/mikrotik-agent.ts",{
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
let beforeBatch=null,afterMetadataRead=null,failStatement=null;
const statement=(query,args=[])=>({query,args,
 bind(...next){return statement(query,next);},
 async first(){const row=sql.prepare(query).get(...args)??null;
  if(afterMetadataRead&&query.startsWith("SELECT * FROM mikrotik_agent_command_metadata")){const fn=afterMetadataRead;afterMetadataRead=null;fn();}return row;},
 async all(){return {results:sql.prepare(query).all(...args)};},
 async run(){return this.runSync();},
 runSync(){if(failStatement?.(query)){failStatement=null;throw Error("fixture injected SQL failure");}return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};}
});
const DB={prepare:statement,async batch(statements){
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
 return {status:response.status,body:await response.json()};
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
const thirdPlain=plainCommand(101);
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
console.log("PASS canonical Router Agent operations: strict explicit MAC/unbind, exact one-shot kick, atomic receipts, duplicate/stale/token/scope fences, old-agent compatibility, zero/one/multiple nested ACK/session/inventory rows, flattened-dictionary rejection and pause CAS; RouterOS execution remains unverified");
