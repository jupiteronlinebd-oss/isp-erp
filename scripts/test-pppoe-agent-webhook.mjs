// Execute the actual PPPoE HTTPS webhook and queue implementation against
// isolated SQLite. No RouterOS runtime, live token or external request is used.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
function load(path,imports={}){
 const exports={};
 const result=ts.transpileModule(read(path),{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(result.diagnostics?.length||0,0,path);
 runInNewContext(result.outputText,{exports,Response,Request,URL,TextEncoder,Uint8Array,crypto:webcrypto,
  require:id=>{assert.ok(Object.hasOwn(imports,id),"Unexpected import "+id);return imports[id];}},{filename:path,timeout:5000});
 return exports;
}
const maintenance=load("app/lib/router-maintenance.server.ts");
const grace=load("app/lib/customer-grace.ts");
const queue=load("app/lib/customer-connection.server.ts",{"./router-maintenance.server":maintenance,"./customer-grace":grace});
const webhook=load("app/lib/pppoe-agent.server.ts",{
 "./mikrotik-telemetry-registrations.server":{},"./auth.server":{},"./customer-connection.server":queue
});
const sql=new DatabaseSync(":memory:");
sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,status TEXT,is_vip INTEGER,expire_date TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,token_hash TEXT);
 CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER);
 CREATE TABLE reseller_wallet_installation(tenant_id TEXT);
 CREATE TABLE router_maintenance_policies(tenant_id TEXT,router_id INTEGER,paused INTEGER,revision INTEGER,outage_delay_minutes INTEGER);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT,due_date TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
 INSERT INTO staff VALUES(1);
 INSERT INTO customers VALUES(1,'fixture_pppoe',1,5,NULL,'active',0,'2999-12-31');
 INSERT INTO packages VALUES(1,5),(2,6);
 INSERT INTO erp_mikrotik_routers VALUES(5,1,1,1),(6,1,2,2);
 INSERT INTO network_ingest_routers VALUES(20,5,1),(21,6,1),(22,NULL,1);
 INSERT INTO network_ingest_credentials VALUES(20,'existing_telemetry_hash');
 INSERT INTO reseller_wallet_installation VALUES('fixture-tenant');
 INSERT INTO invoices VALUES(1,1,1000,'unpaid',NULL,'2999-12-31');
 INSERT INTO payments VALUES(1,1,1,100,0,'completed');`);
sql.exec(read("migrations/0120_mikrotik_pppoe_agents.sql"));
sql.exec(read("migrations/2026-11-13_customer_connection_queue.sql"));
const tokens=new Map([[20,"a".repeat(64)],[21,"b".repeat(64)],[22,"c".repeat(64)]]);
for(const [id,token] of tokens){
 const hash=Buffer.from(await webcrypto.subtle.digest("SHA-256",Buffer.from(token))).toString("hex");
 sql.prepare("INSERT INTO mikrotik_pppoe_agents(router_id,webhook_name,token_hash,created_by_staff_id) VALUES(?,'fixture',?,1)").run(id,hash);
}
let beforeAckWrite=null,beforeRequestWrite=null;
const writes=[];
const totalChanges=()=>Number(sql.prepare("SELECT total_changes() AS n").get().n);
const statement=(query,args=[])=>({
 bind(...next){return statement(query,next);},
 async first(){return sql.prepare(query).get(...args)??null;},
 async all(){return {results:sql.prepare(query).all(...args)};},
 async run(){return this.runSync();},
 runSync(){
  if(beforeRequestWrite&&query.startsWith("UPDATE customer_connection_control SET desired_state=")){
   const change=beforeRequestWrite;beforeRequestWrite=null;change();
  }
  if(beforeAckWrite&&query.startsWith("UPDATE customer_connection_control SET sync_state=")){
   const change=beforeAckWrite;beforeAckWrite=null;change();
  }
  // D1 reports the statement's total_changes delta, including audit-trigger
  // writes. The synthetic concurrent mutation above is a separate operation:
  // its changes must not be attributed to this statement's metadata.
  const before=totalChanges(),direct=sql.prepare(query).run(...args);
  const changes=totalChanges()-before;
  writes.push({query,changes,directChanges:Number(direct.changes)});
  return {success:true,meta:{changes}};
 }
});
const DB={prepare:statement,async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s.runSync());sql.exec("COMMIT");return result;}catch(error){sql.exec("ROLLBACK");throw error;}}};
const env={DB};
async function http(body,{id=20,method="POST",authorization="Bearer "+tokens.get(id),type="application/json",raw=false}={}){
 const headers=new Headers();if(authorization!==null)headers.set("Authorization",authorization);if(type!==null)headers.set("Content-Type",type);
 const request=new Request("https://fixture.invalid/api/mikrotik/pppoe-agents/"+id+"/commands",{method,headers,...(method==="GET"?{}:{body:raw?body:JSON.stringify(body)})});
 const response=await webhook.handlePppoeAgentWebhook(request,env,id);
 assert.equal(response.headers.get("Cache-Control"),"no-store");
 return {status:response.status,body:await response.json()};
}
const current=()=>sql.prepare("SELECT * FROM customer_connection_control WHERE customer_id=1").get();
const audits=()=>sql.prepare("SELECT * FROM customer_connection_control_audit ORDER BY id").all();
const controlSnapshot=()=>JSON.stringify([current(),audits()]);
const preserved=()=>JSON.stringify(["customers","packages","invoices","payments","network_ingest_credentials"].map(table=>{
 const key=table==="network_ingest_credentials"?"router_id":"id";
 return sql.prepare("SELECT * FROM "+table+" ORDER BY "+key).all();
}));
const credentialHashes=()=>JSON.stringify(sql.prepare("SELECT router_id,token_hash,rotated_at FROM mikrotik_pppoe_agents ORDER BY router_id").all());
const originalData=preserved(),originalCredentials=credentialHashes();
let version=0;
async function requestState(desired){
 const previous=current(),auditCount=audits().length,writeCount=writes.length;
 const result=await queue.requestConnection(DB,1,desired,1,version);
 assert.equal(result.status,200,`Request ${desired} must accept one control write plus its audit trigger; committed version=${current()?.version}, audits=${audits().length}, D1 changes=${writes.at(-1)?.changes}`);const data=await result.json();version=data.version;
 assert.equal(data.sync_state,"pending");assert.equal(data.desired_state,desired);
 assert.equal(version,(previous?.version||0)+1);
 assert.equal(current().desired_state,desired);assert.equal(current().sync_state,"pending");
 assert.equal(writes.length,writeCount+1);
 assert.equal(writes.at(-1).directChanges,1);assert.equal(writes.at(-1).changes,2);
 assert.equal(audits().length,auditCount+1);
 const audit=audits().at(-1);
 assert.equal(audit.action,"requested");assert.equal(audit.version,version);assert.equal(audit.actor_staff_id,1);
 assert.equal(audit.previous_desired_state,previous?.desired_state??null);assert.equal(audit.desired_state,desired);
 return {customer_id:1,version,desired_state:desired,applied:true,observed_state:desired,error:""};
}
// Actual command pull and acknowledgement across OFF → ON → OFF, with no
// dependence on active-session telemetry to prove the configured state.
for(const desired of ["off","on","off"]){
 const ack=await requestState(desired),requestedSnapshot=controlSnapshot(),requestWrites=writes.length;
 const retried=await queue.requestConnection(DB,1,desired,1,version);
 assert.equal(retried.status,200);assert.equal((await retried.json()).version,version);
 assert.equal(writes.length,requestWrites);assert.equal(controlSnapshot(),requestedSnapshot);
 const staleRequest=await queue.requestConnection(DB,1,desired,1,version-1);
 assert.equal(staleRequest.status,409);assert.equal(writes.length,requestWrites);assert.equal(controlSnapshot(),requestedSnapshot);
 const pull=await http(undefined,{method:"GET"});
 assert.equal(pull.status,200);
 assert.deepEqual(pull.body.commands,[{customer_id:1,desired_state:desired,version,pppoe_username:"fixture_pppoe"}]);
 const auditCount=audits().length;
 const accepted=await http(ack);assert.equal(accepted.status,200);assert.equal(accepted.body.sync_state,"synced");
 assert.equal(current().last_synced_state,desired);assert.equal(current().last_attempt_router_id,20);
 assert.equal(writes.at(-1).directChanges,1);assert.equal(writes.at(-1).changes,2);
 assert.equal(audits().length,auditCount+1);assert.equal(audits().at(-1).action,"synced");
 assert.equal(audits().at(-1).version,version);assert.equal(audits().at(-1).router_id,20);
 const snapshot=controlSnapshot(),duplicate=await http(ack);
 assert.equal(duplicate.status,200);assert.equal(duplicate.body.already_acknowledged,true);assert.equal(controlSnapshot(),snapshot);
 assert.deepEqual((await http(undefined,{method:"GET"})).body.commands,[]);
}
const good=await requestState("on");
const pending=controlSnapshot();
// Strict JSON types remain unchanged: never coerce quoted IDs, yes/no or
// string/number booleans. Diagnostics reveal field names, never submitted data.
const invalid=[];
for(const key of ["customer_id","version"]){
 for(const value of ["1",0,-1,1.5,Number.MAX_SAFE_INTEGER+1,true,null])invalid.push([{...good,[key]:value},[key]]);
}
for(const value of ["true","false","yes","no",1,0,null])invalid.push([{...good,applied:value},["applied"]]);
for(const value of [true,false,"ON","yes","secret_input_marker",null])invalid.push([{...good,desired_state:value},["desired_state"]]);
for(const value of [true,false,1,"ON","secret_input_marker"])invalid.push([{...good,observed_state:value},["observed_state"]]);
for(const body of [null,[],{}, {results:[{id:1,success:true,enabled:true,control_version:version}]}])invalid.push([body,["customer_id","version","desired_state","applied"]]);
for(const [body,fields] of invalid){
 const result=await http(body);assert.equal(result.status,400);assert.equal(result.body.error_code,"invalid_acknowledgement");
 assert.deepEqual(result.body.invalid_fields,fields);assert.equal(JSON.stringify(result.body).includes("secret_input_marker"),false);
 assert.equal(controlSnapshot(),pending);
}
const malformed=await http('{"secret_input_marker":',{raw:true});
assert.equal(malformed.status,400);assert.equal(malformed.body.error_code,"malformed_json");
assert.equal(JSON.stringify(malformed.body).includes("secret_input_marker"),false);assert.equal(controlSnapshot(),pending);
assert.equal((await http(good,{type:"text/plain"})).status,415);
assert.equal((await http("x".repeat(4097),{raw:true})).status,413);
assert.equal((await http(good,{method:"PUT"})).status,405);
assert.equal((await http(good,{id:0})).status,400);
for(const authorization of [null,"Bearer wrong","Bearer "+"d".repeat(64),"Bearer josmt_"+tokens.get(20)]){
 const seen=sql.prepare("SELECT last_seen_at FROM mikrotik_pppoe_agents WHERE router_id=20").get();
 assert.equal((await http(good,{authorization})).status,401);
 assert.deepEqual(sql.prepare("SELECT last_seen_at FROM mikrotik_pppoe_agents WHERE router_id=20").get(),seen);
 assert.equal(controlSnapshot(),pending);
}
sql.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=20");
assert.equal((await http(good)).status,401);sql.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=20");
assert.equal((await http(good,{id:21})).status,403);assert.equal(controlSnapshot(),pending);
const unlinked=await http(undefined,{id:22,method:"GET"});
assert.equal(unlinked.status,200);assert.equal(unlinked.body.mapping_required,true);assert.equal(unlinked.body.read_only,true);assert.deepEqual(unlinked.body.commands,[]);
assert.equal((await http(good,{id:22})).status,409);assert.equal(controlSnapshot(),pending);
sql.exec("INSERT INTO customer_network_devices VALUES(1,5,'online'),(1,6,'online')");
assert.equal((await http(good)).status,403);sql.exec("DELETE FROM customer_network_devices");assert.equal(controlSnapshot(),pending);
assert.equal((await http({...good,version:version-1,desired_state:"off",observed_state:"off"})).status,409);
assert.equal(controlSnapshot(),pending);
sql.exec("UPDATE customers SET username='renamed_fixture' WHERE id=1");
assert.equal((await http(good)).status,409);sql.exec("UPDATE customers SET username='fixture_pppoe' WHERE id=1");assert.equal(controlSnapshot(),pending);

// Failure reports are accepted evidence, not successful application. Both
// explicit null and absent observed_state remain compatible with RouterOS.
for(const observed of [null,undefined]){
 const failed={...good,applied:false,error:"no_exact_pppoe_secret"};
 if(observed===undefined)delete failed.observed_state;else failed.observed_state=observed;
 const auditCount=audits().length,retryCount=current().retry_count;
 const result=await http(failed);assert.equal(result.status,200);assert.equal(result.body.success,true);assert.equal(result.body.sync_state,"failed");
 assert.equal(writes.at(-1).directChanges,1);assert.equal(writes.at(-1).changes,2);
 assert.equal(audits().length,auditCount+1);assert.equal(audits().at(-1).action,"failed");
 assert.equal(current().retry_count,retryCount+1);
 assert.equal(current().last_synced_state,"off");assert.equal(current().last_error,"no_exact_pppoe_secret");assert.ok(current().next_retry_at);
 assert.deepEqual((await http(undefined,{method:"GET"})).body.commands,[]);
}
const mismatch=await http({...good,observed_state:"off",error:"observed_state_mismatch"});
assert.equal(mismatch.status,200);assert.equal(mismatch.body.sync_state,"failed");assert.equal(current().last_synced_state,"off");
const unverified=await http({...good,observed_state:null,error:"<secret_input_marker>"});
assert.equal(unverified.status,200);assert.equal(unverified.body.sync_state,"failed");assert.equal(current().last_error,"Router state not verified");
assert.equal((await http(good)).body.sync_state,"synced");assert.equal(current().retry_count,0);assert.equal(current().next_retry_at,null);

// Mutations after the early scope/username reads but before the final UPDATE
// cannot reuse the previous authorization. No sync audit is created on denial.
const raceAck=await requestState("off");
const races=[
 [()=>sql.exec("UPDATE customers SET username='changed_during_ack' WHERE id=1"),()=>sql.exec("UPDATE customers SET username='fixture_pppoe' WHERE id=1")],
 [()=>sql.exec("UPDATE customers SET mikrotik_router_id=6 WHERE id=1"),()=>sql.exec("UPDATE customers SET mikrotik_router_id=5 WHERE id=1")],
 [()=>sql.exec("UPDATE network_ingest_routers SET mikrotik_router_id=6 WHERE id=20"),()=>sql.exec("UPDATE network_ingest_routers SET mikrotik_router_id=5 WHERE id=20")],
 [()=>sql.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=20"),()=>sql.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=20")],
 [()=>sql.exec("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=5"),()=>sql.exec("UPDATE erp_mikrotik_routers SET is_active=1 WHERE id=5")],
 [()=>sql.exec("UPDATE customers SET archived_at=datetime('now') WHERE id=1"),()=>sql.exec("UPDATE customers SET archived_at=NULL WHERE id=1")],
 [()=>sql.exec("INSERT INTO customer_network_devices VALUES(1,6,'online')"),()=>sql.exec("DELETE FROM customer_network_devices")]
];
for(const [change,restore] of races){
 const snapshot=controlSnapshot();beforeAckWrite=change;
 const rejected=await http(raceAck);assert.equal(rejected.status,409);assert.equal(beforeAckWrite,null);assert.equal(controlSnapshot(),snapshot);
 assert.equal(writes.at(-1).directChanges,0);assert.equal(writes.at(-1).changes,0);restore();
}
const beforeVersionRace=audits().length;
beforeAckWrite=()=>sql.exec("UPDATE customer_connection_control SET version=version+1,desired_state='on',sync_state='pending' WHERE customer_id=1");
assert.equal((await http(raceAck)).status,409);assert.equal(current().desired_state,"on");assert.equal(current().sync_state,"pending");
assert.equal(audits().length,beforeVersionRace+1);assert.equal(audits().at(-1).action,"requested");
 assert.equal(writes.at(-1).directChanges,0);assert.equal(writes.at(-1).changes,0,
  "A concurrent revision and its audit must not inflate the rejected ACK statement's metadata");
// The final mapping fence preserves both existing fallback paths.
version=current().version;
for(const deviceOnly of [false,true]){
 const ack=await requestState(current().desired_state==="on"?"off":"on");
 sql.prepare("UPDATE customers SET mikrotik_router_id=NULL,package_id=? WHERE id=1").run(deviceOnly?null:1);
 if(deviceOnly)sql.exec("INSERT INTO customer_network_devices VALUES(1,5,'online')");
 assert.equal((await http(undefined,{method:"GET"})).body.commands.length,1);
 assert.equal((await http(ack)).body.sync_state,"synced");
 sql.exec("UPDATE customers SET mikrotik_router_id=5,package_id=1 WHERE id=1;DELETE FROM customer_network_devices");
}
// A competing request commits outside this statement's metadata window.
// Even with that trigger write, the stale compare-and-swap must remain 409.
const desiredAfterRace=current().desired_state==="on"?"off":"on",requestRaceVersion=current().version,requestRaceAudits=audits().length;
beforeRequestWrite=()=>sql.prepare("UPDATE customer_connection_control SET desired_state=?,sync_state='pending',version=version+1 WHERE customer_id=1").run(desiredAfterRace);
const requestRace=await queue.requestConnection(DB,1,desiredAfterRace,1,requestRaceVersion);
assert.equal(requestRace.status,409);assert.equal(beforeRequestWrite,null);
assert.equal(current().version,requestRaceVersion+1);assert.equal(current().desired_state,desiredAfterRace);
assert.equal(audits().length,requestRaceAudits+1);assert.equal(audits().at(-1).action,"requested");
assert.equal(writes.at(-1).directChanges,0);assert.equal(writes.at(-1).changes,0);
assert.equal(preserved(),originalData);assert.equal(credentialHashes(),originalCredentials);

// The optional scheduled transaction uses the same helper and real triggers.
// Its follow-up retains SQLite changes()=1, which excludes trigger writes even
// though D1's per-statement metadata includes them. Denial and rollback must
// leave neither a request audit nor an accepted transaction receipt behind.
sql.exec(`INSERT INTO customers VALUES(2,'fixture_scheduled',1,5,NULL,'active',0,'2999-12-31');
 CREATE TABLE fixture_connection_receipts(customer_id INTEGER REFERENCES customers(id),version INTEGER,accepted INTEGER CHECK(accepted=1),PRIMARY KEY(customer_id,version));`);
const scheduledState=()=>sql.prepare("SELECT * FROM customer_connection_control WHERE customer_id=2").get()??null;
const scheduledAudits=()=>sql.prepare("SELECT * FROM customer_connection_control_audit WHERE customer_id=2 ORDER BY id").all();
const receipts=()=>sql.prepare("SELECT * FROM fixture_connection_receipts ORDER BY customer_id,version").all();
const scheduledSnapshot=()=>JSON.stringify([scheduledState(),scheduledAudits(),receipts()]);
const scheduledPreserved=preserved();
const transaction=(allowed,fail=false)=>({condition:"?=1",bindings:[allowed?1:0],afterAccepted:next=>[
 DB.prepare("INSERT INTO fixture_connection_receipts(customer_id,version,accepted) SELECT 2,?,? WHERE changes()=1").bind(next,fail?0:1)
]});
for(const [expected,desired] of [[0,"off"],[1,"on"]]){
 const before=scheduledSnapshot(),writeCount=writes.length;
 const denied=await queue.requestConnection(DB,2,desired,1,expected,transaction(false));
 assert.equal(denied.status,409);assert.equal(scheduledSnapshot(),before);
 assert.deepEqual(writes.slice(writeCount).map(w=>w.changes),[0,0]);
 const accepted=await queue.requestConnection(DB,2,desired,1,expected,transaction(true));
 assert.equal(accepted.status,200);assert.equal((await accepted.json()).version,expected+1);
 assert.equal(scheduledState().desired_state,desired);assert.equal(scheduledState().sync_state,"pending");
 assert.equal(scheduledAudits().length,expected+1);assert.equal(scheduledAudits().at(-1).action,"requested");
 assert.equal(receipts().length,expected+1);
 assert.deepEqual(writes.slice(-2).map(w=>({direct:w.directChanges,metadata:w.changes})),[{direct:1,metadata:2},{direct:1,metadata:1}]);
 const snapshot=scheduledSnapshot(),retryWrites=writes.length;
 const duplicate=await queue.requestConnection(DB,2,desired,1,expected+1,transaction(true));
 assert.equal(duplicate.status,409);assert.equal(scheduledSnapshot(),snapshot);assert.equal(writes.length,retryWrites);
 const stale=await queue.requestConnection(DB,2,desired,1,expected,transaction(true));
 assert.equal(stale.status,409);assert.equal(scheduledSnapshot(),snapshot);assert.equal(writes.length,retryWrites);
}
const rollbackSnapshot=scheduledSnapshot();
await assert.rejects(queue.requestConnection(DB,2,"off",1,2,transaction(true,true)),/CHECK constraint failed/);
assert.equal(scheduledSnapshot(),rollbackSnapshot,"A failing follow-up rolls back the request, trigger audit and receipt together");
assert.equal(preserved(),scheduledPreserved);assert.equal(credentialHashes(),originalCredentials);
sql.close();
console.log("PASS actual PPPoE webhook: D1 trigger-inclusive statement metadata; first OFF/ON/OFF request+ACK/audits; retries, duplicates, stale and zero-write races; typed diagnostics and mapping guards; atomic scheduled accept/deny/rollback; credentials and billing preserved");
