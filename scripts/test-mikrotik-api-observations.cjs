// Actual production observation code and SQLite UPSERTs. Device I/O is a bounded
// fake so the test verifies timer evidence, read failover and mapping races.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const {DatabaseSync}=require("node:sqlite"),ts=require("typescript");
const transpile=path=>ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const policy={pull:true,routes:[{key:"api",enabled:true},{key:"api_ssl",enabled:true},{key:"direct_rest",enabled:false}]};
let modes=[],fail=true;
const durationSource=fs.readFileSync("app/lib/mikrotik-direct-operations.server.ts","utf8");
const parserSource=durationSource.slice(durationSource.indexOf("export function directSessionUptime("),durationSource.indexOf("async function proofKey("));
const parserModule={exports:{}};vm.runInNewContext(ts.transpileModule(parserSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:parserModule.exports,Number,Math});
const moduleUnderTest={exports:{}};
vm.runInNewContext(transpile("app/lib/mikrotik-api-observations.server.ts"),{
 exports:moduleUnderTest.exports,Date,Map,Error,Number,
 require(name){
  if(name.endsWith("mikrotik-cascade.server"))return {routerTransportTenant:async(_,__,tenant)=>{assert(!tenant||tenant==="tenant-one");return "tenant-one";}};
  if(name.endsWith("mikrotik-direct-operations.server"))return {directSessionUptime:parserModule.exports.directSessionUptime,withDirectTransport:async(_,tenant,id,mode,work)=>{assert.equal(tenant,"tenant-one");assert.equal(id,7);modes.push(mode);if(fail&&mode==="api")throw Error("unreachable");return work(async()=>[{name:"fixture"}]);}};
  if(name.endsWith("mikrotik-workspace.server"))return {workspacePolicy:async()=>({policy})};
  if(name.endsWith("mikrotik-workspace"))return {orderedPaths:(p,supported)=>p.routes.filter(r=>r.enabled&&supported.includes(r.key)).map(r=>r.key)};
  throw Error(name);
 }
});
const {apiSessionObservations,readRouterApi}=moduleUnderTest.exports;
const workerSource=fs.readFileSync("workers/app.ts","utf8");
const saveSource=workerSource.slice(workerSource.indexOf("function saveApiSessionObservation("),workerSource.indexOf("async function handleMikrotikSelectedClientSync("));
const saveModule={exports:{}};
vm.runInNewContext(ts.transpileModule(saveSource+"\nexports.saveApiSessionObservation=saveApiSessionObservation;",{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:saveModule.exports});
const {saveApiSessionObservation}=saveModule.exports;
const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER);
 CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,status_source TEXT,offline_since TEXT,last_online_at TEXT,last_checked_at TEXT,last_session_id TEXT,updated_at TEXT,online_since TEXT);
 INSERT INTO customers VALUES(1,'fixture','pppoe',NULL,7,1);
 INSERT INTO packages VALUES(1,9);
 INSERT INTO erp_mikrotik_routers VALUES(7,1),(9,1);
 INSERT INTO reseller_wallet_installation VALUES(1,'tenant-one');
 INSERT INTO mikrotik_managed_routers VALUES('tenant-one',7);`);
const db={prepare(query){const statement=sql.prepare(query);return {bind(...args){return {run:()=>statement.run(...args)}}}}};
const now=Date.parse("2026-12-03T02:00:00.000Z");
const observation=(rows,offset=0)=>apiSessionObservations(rows,now+offset)("fixture");
const row=()=>sql.prepare("SELECT * FROM customer_connection_state WHERE customer_id=1").get();
const save=(value,tenant="tenant-one",router=7)=>saveApiSessionObservation(db,tenant,router,1,"fixture",value).run();
const online=uptime=>[{name:"fixture",service:"pppoe","session-id":"SESSION",uptime}];

(async()=>{
 const result=await readRouterApi({DB:db},7,call=>call("/ppp/active"));
 assert.equal(result.transport,"api_ssl");assert.deepEqual(modes,["api","api_ssl"]);
 modes=[];fail=false;await readRouterApi({DB:db},7,call=>call("/ppp/active"));assert.deepEqual(modes,["api"]);
 policy.pull=false;modes=[];await assert.rejects(readRouterApi({DB:db},7,()=>{}),/sync is off/);assert.deepEqual(modes,[]);policy.pull=true;
 save(observation([]));assert.equal(row().connection_status,"offline");assert.equal(row().offline_since,null);assert.equal(row().last_online_at,null,"No prior connection is fabricated by first offline observation");
 save(observation(online("2d14h35m10s"),1000));
 assert.equal(row().online_since,new Date(now+1000-225310000).toISOString(),"Current uptime comes from active session, not status-check time");
 assert.equal(row().last_online_at,new Date(now+1000).toISOString());
 save(observation(online(undefined),2000));assert.equal(row().online_since,null,"Missing uptime must use Online fallback, never an old/now timestamp");
 save(observation([...online("30s"),...online("50s")],3000));assert.equal(row().connection_status,"online");assert.equal(row().online_since,null,"Ambiguous sessions do not invent a start time");assert.equal(row().last_session_id,null);
 save(observation([],4000));const ended=row().offline_since;assert.equal(ended,new Date(now+4000).toISOString());
 save(observation([],6000));assert.equal(row().offline_since,ended,"Repeated offline observation does not reset downtime");
 assert.equal(save(observation(online("10s"),5000)).changes,0,"An older in-flight API result cannot overwrite a newer observation");
 save(observation(online("3s"),7000));assert.equal(row().online_since,new Date(now+4000).toISOString());assert.equal(row().offline_since,null);
 sql.prepare("UPDATE customer_connection_state SET last_online_at=NULL WHERE customer_id=1").run();
 save(observation([],7500));assert.equal(row().offline_since,new Date(now+7500).toISOString(),"Verified current session start remains positive connection evidence");
 assert.equal(save(observation([],8000),"foreign").changes,0);
 assert.equal(save(observation([],8000),"tenant-one",9).changes,0,"Explicit client router overrides package router");
 sql.prepare("UPDATE customers SET mikrotik_router_id=9 WHERE id=1").run();assert.equal(save(observation([],8000)).changes,0,"Mapping change fences in-flight API result");
 sql.prepare("UPDATE customers SET mikrotik_router_id=7 WHERE id=1").run();sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id='foreign'").run();assert.equal(save(observation([],8000)).changes,0);
 sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id='tenant-one'").run();sql.prepare("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=7").run();assert.equal(save(observation([],8000)).changes,0);
 for(const invalid of [null,{},[{name:"fixture"}],Array(50001).fill({})])assert.throws(()=>observation(invalid));
 for(const invalid of ["unknown","-1s","999999999999999s"]){const parsed=observation(online(invalid));assert.equal(parsed.online,true);assert.equal(parsed.onlineSince,null);}
 const worker=fs.readFileSync("workers/app.ts","utf8");
 const handler=worker.slice(worker.indexOf("async function handleMikrotikSelectedClientSync("),worker.indexOf("async function handleMikrotikInterfaceStatus("));
 assert(handler.includes("apiSessionObservations(activeRows,Date.now())"));assert(handler.includes("saveApiSessionObservation(env.DB,tenant,"));assert(!handler.includes("online_since=CASE"));
 console.log("PASS API observation failover, MikroTik uptime, missing/ambiguous fallback, offline history, tenant/mapping and stale-response guards.");
})().catch(error=>{console.error(error);process.exitCode=1;});
