// Execute the actual query helpers and Worker handlers against isolated SQLite.
// Protocol/tenant/RBAC functions are production code; no live network or writes.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript"),{DatabaseSync}=require("node:sqlite");
require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
global.fetch=()=>{throw Error("Network query regression cannot contact routers or providers");};
const {readRouterLiveReadings,routerCollection,parseCollection}=require("../app/lib/mikrotik-collection.server.ts"),{collectionPreset}=require("../app/lib/mikrotik-collection.ts");
const {legacyPolicy,validPolicy}=require("../app/lib/mikrotik-workspace.ts"),{hardwareAccess}=require("../app/lib/hardware-permissions.server.ts"),{hardwareAllowed}=require("../app/lib/hardware-permissions.ts");
const {tenantForWorkspace}=require("../app/lib/mikrotik-workspace.server.ts"),{hasPermission,getStaffSession}=require("../app/lib/auth.server.ts");
const {oracleHistoryEnabled,readOraclePacketLoss}=require("../app/lib/oracle-history.server.ts"),{readPacketLossHistory}=require("../workers/lib/packet-loss-history.ts");
const sql=new DatabaseSync(":memory:"),queries=[],tenant="owner_standalone";
const DB={prepare(query){const statement=sql.prepare(query),args=[];queries.push(query);return {bind(...values){args.splice(0,args.length,...values);return this;},async all(){return {success:true,results:statement.all(...args)};},async first(key){const row=statement.get(...args);return key?row?.[key]??null:row??null;},run(){throw Error("Read route attempted a write: "+query);}};},async batch(statements){
 // The actual history report batches SELECTs. SQLite still forbids a batch write.
 sql.exec("PRAGMA query_only=ON; BEGIN");
 try{const results=await Promise.all(statements.map(statement=>statement.all()));sql.exec("COMMIT");return results;}
 catch(error){sql.exec("ROLLBACK");throw error;}
 finally{sql.exec("PRAGMA query_only=OFF");}
}};
sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE tenant_installation_state(tenant_id TEXT); INSERT INTO tenant_installation_state VALUES('owner_standalone');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,port INTEGER,routeros_version TEXT,board_name TEXT,last_test_status TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
 CREATE TABLE network_ingest_credentials(router_id INTEGER,last_seen_at TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(7,'Fixture A','a.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(8,'Fixture B','b.fixture.invalid',NULL,'6.49','CHR',NULL,1,20,200),(9,'Other POP','c.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,101),(70,'Distinct inventory 70','d.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(11,'Foreign tenant','e.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(12,'Not enrolled','f.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(13,'Archived','g.fixture.invalid',NULL,'7.24.5','CHR',NULL,0,10,100),(15,'Direct POP','h.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,NULL,300);
 INSERT INTO mikrotik_managed_routers VALUES(7,'owner_standalone'),(8,'owner_standalone'),(9,'owner_standalone'),(70,'owner_standalone'),(11,'foreign-tenant');
 INSERT INTO network_ingest_routers VALUES(70,'Source A',7,1,datetime('now')),(80,'Source B',8,1,datetime('now')),(90,'Source C',9,1,datetime('now')),(700,'Source D',70,1,datetime('now')),(110,'Foreign source',11,1,datetime('now')),(130,'Archived source',13,0,datetime('now')),(150,'Direct POP source',15,1,datetime('now')),(50,'Standalone source',NULL,1,datetime('now'));
 INSERT INTO enterprise_staff_scopes VALUES(41,10,100),(42,10,NULL),(43,NULL,300);
 INSERT INTO scope_hardware_permissions VALUES('pop:100','["mikrotik.view"]'),('pop:300','["mikrotik.view"]');
`);
for(const file of ["0039_mikrotik_live_telemetry.sql","0041_ping_telemetry_raw_payload.sql","0062_packet_loss_sites.sql"])sql.exec(fs.readFileSync("migrations/"+file,"utf8"));
sql.exec("CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY,router_id INTEGER,interface_name TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT,received_at TEXT)");
const now=Date.now()-2000,stamp=(seconds=0)=>new Date(now+seconds*1000).toISOString(),keys={enabled:"custom_"+"a".repeat(24),missing:"custom_"+"b".repeat(24),disabled:"custom_"+"c".repeat(24),changed:"custom_"+"d".repeat(24)};
const setPolicy=(id,policy)=>sql.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("network.mikrotik.collection.inventory."+id,JSON.stringify(policy));
for(const id of [7,8,9,70,11,12,15])setPolicy(id,collectionPreset(true));
const target=sql.prepare("INSERT INTO network_ping_targets(name,address,target_key,is_enabled,updated_at) VALUES(?,?,?,?,?)");
target.run("Configured fixture cache","cache.fixture.invalid",keys.enabled,1,stamp(-3600));target.run("Waiting fixture target","waiting.fixture.invalid",keys.missing,1,stamp(-3600));target.run("Disabled fixture target","disabled.fixture.invalid",keys.disabled,0,stamp(-3600));target.run("Edited fixture target","current.fixture.invalid",keys.changed,1,stamp(-30));
let sampleId=0;
function ping(router,key,loss,latency=10,seconds=0,address="192.0.2.100"){
 const table=key.startsWith("custom_")?"network_custom_ping_samples":"network_router_ping_samples";
 sql.prepare("INSERT INTO "+table+"(router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run(router,"fixture-"+(++sampleId),key,key.startsWith("custom_")?"Historical target label":"Fixture Internet",address,loss===100?"offline":"online",latency,loss,stamp(seconds),stamp(),"192.0.2.1","192.0.2.100","fixture-wan","192.0.2.254");
}
ping(70,"google",10,12,-10);ping(70,"google",0,8,-70);ping(80,"google",90,100,-10);ping(90,"google",50,50,-10);ping(700,"google",75,75,-10);ping(110,"google",99,99,-10);ping(150,"google",15,15,-10);ping(50,"google",20,20,-10);
ping(70,keys.enabled,2,3,-10,"cache.fixture.invalid");ping(70,keys.disabled,100,null,-10,"disabled.fixture.invalid");ping(70,keys.changed,20,8,-60,"old.fixture.invalid");
const addTraffic=sql.prepare("INSERT INTO network_traffic_samples(router_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at) VALUES(?,?,?,?,?,?)");
for(let i=0;i<75;i++)addTraffic.run(70,"aggregate",i*1000,i*500,stamp(-2400+i*30),stamp());
addTraffic.run(70,"aggregate",0,0,stamp(),stamp()); // A real measured zero remains valid.
addTraffic.run(80,"aggregate",999999,888888,stamp(),stamp());
addTraffic.run(70,"fixture-interface",123456,123456,stamp(),stamp());
addTraffic.run(70,"aggregate",123456,123456,stamp(600),stamp());
addTraffic.run(70,"aggregate",123456,123456,stamp(-3700),stamp());
addTraffic.run(70,"aggregate",-5,0,stamp(-5),stamp());

const source=fs.readFileSync("workers/app.ts","utf8"),tree=ts.createSourceFile("workers/app.ts",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const functions=["handleNetworkIngestStatus","handlePacketLossHistory","networkIsAdmin"].map(name=>{const node=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(node,"Actual Worker function exists: "+name);return node.getText(tree);}).join("\n");
const runtime={};vm.runInNewContext(ts.transpileModule(functions+"\nexport {handleNetworkIngestStatus,handlePacketLossHistory};",{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:runtime,Request,Response,URL,Date,Number,Map,Set,console,tenantForWorkspace,hardwareAccess,hardwareAllowed,hasPermission,getStaffSession,routerCollection,parseCollection,oracleHistoryEnabled,readOraclePacketLoss,readPacketLossHistory});
const env={DB,PAYMENT_POLICY_MODE:"owner_standalone"},staff={staffId:41,role:"staff",permissions:["network.mikrotik.view"]},admin={staffId:1,role:"super_admin",permissions:["*"]};
async function call(kind,params="",actor=staff,environment=env){
 try{const response=await runtime[kind==="live"?"handleNetworkIngestStatus":"handlePacketLossHistory"](new Request("https://erp.fixture.invalid/api/network-ingest/"+(kind==="live"?"status?view=ping&":"packet-loss?")+params),environment,actor);return {status:response.status,body:await response.json()};}
 catch(error){if(error instanceof Response)return {status:error.status,body:await error.json()};throw error;}
}
(async()=>{
 await assert.rejects(DB.batch([DB.prepare("INSERT INTO settings(key,value) VALUES('fixture.batch.write','forbidden')")]),/readonly/i);
 assert.equal(sql.prepare("SELECT value FROM settings WHERE key='fixture.batch.write'").get(),undefined,"Batched reads cannot mutate the fixture");
 const defaults=legacyPolicy([],false);assert(validPolicy(defaults));assert.equal(defaults.routes.length,6);assert(defaults.routes.every(route=>route.enabled),"Every absent mode defaults open");
 const selected=legacyPolicy([{mode_key:"api",enabled:0,priority:1},{mode_key:"api_ssl",enabled:1,priority:2}],"api_ssl");assert.equal(selected.routes[0].key,"api");assert.equal(selected.routes[0].enabled,false);assert(selected.routes.slice(1).every(route=>route.enabled),"Explicit OFF survives while absent modes remain open");
 const readings=await readRouterLiveReadings(DB,7,collectionPreset(true),tenant);
 assert.deepEqual({...readings.traffic},{rx_bps:0,tx_bps:0,observed_at:stamp()},"Real zero and exact source timestamp survive");assert.equal(readings.history.length,60,"The graph history is bounded");
 assert(readings.history.every(row=>row.rx_bps>=0&&Date.parse(row.observed_at)<=Date.now()&&Date.parse(row.observed_at)>=Date.now()-3600000));assert.equal(readings.history.at(-1).observed_at,stamp());assert(!readings.history.some(row=>row.rx_bps===999999||row.rx_bps===123456));
 const configured=readings.pings.find(row=>row.target_key===keys.enabled);assert.equal(configured.target_label,"Configured fixture cache");assert.equal(configured.latency_ms,3);assert.equal(configured.observed_at,stamp(-10));
 for(const key of [keys.missing,keys.changed]){const missing=readings.pings.find(row=>row.target_key===key);assert(missing);assert.equal(missing.status,"unknown");assert.equal(missing.latency_ms,null);assert.equal(missing.packet_loss,null);assert.equal(missing.observed_at,null);}
 assert(!readings.pings.some(row=>row.target_key===keys.disabled));
 const foreign=await readRouterLiveReadings(DB,7,collectionPreset(true),"foreign-tenant");assert.equal(foreign.traffic,null);assert.equal(foreign.history.length,0);assert.equal(foreign.pings.length,0);
 const foreignRouter=await readRouterLiveReadings(DB,11,collectionPreset(true),tenant);assert.equal(foreignRouter.traffic,null);assert.equal(foreignRouter.pings.length,0);
 const before=queries.length;assert.deepEqual(await readRouterLiveReadings(DB,7,collectionPreset(false),tenant),{});assert.equal(queries.length,before,"OFF collection does not even query hidden measurements");
 const live=await call("live","router_id=7");assert.equal(live.status,200);assert.equal(live.body.selectedRouterId,7);assert.deepEqual(live.body.routers.map(row=>row.id),[70]);assert(live.body.pingSamples.length>0);assert(live.body.pingSamples.every(row=>row.router_id===70&&row.mikrotik_router_id===7));assert(!live.body.pingSamples.some(row=>[keys.disabled,keys.changed].includes(row.target_key)),"Disabled or superseded target evidence is omitted");assert(live.body.erpRouters.some(row=>row.id===70));assert(!live.body.erpRouters.some(row=>[8,9,11,15].includes(row.id)));
 const pingQuery=queries.findLast(query=>query.includes("WITH RECURSIVE targets(router_id,target_key)")&&query.includes("network_custom_ping_samples"));assert(pingQuery);
 const plan=sql.prepare("EXPLAIN QUERY PLAN "+pingQuery).all(70,70).map(row=>row.detail);
 for(const table of ["router","custom"])assert(plan.some(detail=>detail.includes("SEARCH s USING COVERING INDEX idx_network_"+table+"_ping_")&&detail.includes("router_id=? AND target_key=?")),"Each "+table+" target seeks its indexed latest sample: "+JSON.stringify(plan));
 assert(!plan.some(detail=>/^SCAN [ps](?: |$)/.test(detail)),"Latest-sample reads cannot scan retained history: "+JSON.stringify(plan));
 assert(plan.filter(detail=>/SEARCH p USING INTEGER PRIMARY KEY/.test(detail)).length>=2,"Both branches fetch only the chosen sample IDs");
 const collision=await call("live","router_id=70");assert.deepEqual(collision.body.routers.map(row=>row.id),[700]);assert(collision.body.pingSamples.every(row=>row.router_id===700),"An inventory ID equal to another router's telemetry ID cannot cross-bind");
 for(const kind of ["live","history"]){
  for(const invalid of ["0","-1","7x","1.5","9007199254740993",""]){assert.equal((await call(kind,"router_id="+encodeURIComponent(invalid))).status,400,kind+" invalid selection "+invalid);}
  for(const denied of [8,9,11,13,999])assert.equal((await call(kind,"router_id="+denied)).status,403,kind+" Branch/POP/tenant denial "+denied);
  assert.equal((await call(kind,"router_id=15",{...staff,staffId:43})).status,200,"Direct POP grants use the same scope resolver");
  assert.equal((await call(kind,"router_id=7",{...staff,staffId:43})).status,403);
  assert.equal((await call(kind,"router_id=11",admin)).status,403,"Head access never overrides foreign tenant ownership");
  assert.equal((await call(kind,"router_id=7",admin,{...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_DB:{},PAYMENT_POLICY_TENANT_ID:"foreign-tenant"})).status,403,"Installation tenant mismatch fails closed");
 }
 const history=await call("history","router_id=7&target=google");assert.equal(history.status,200);assert.equal(history.body.total,1);assert.deepEqual(history.body.rows.map(row=>row.router_id),[70]);assert.equal(history.body.summary[0].average_loss,10);assert.equal(history.body.metadata.records,1);assert.equal(history.body.hourly.reduce((sum,row)=>sum+row.samples,0),2,"Hourly includes the same router's real zero-loss sample");assert.equal(history.body.hourly.reduce((sum,row)=>sum+row.loss_events,0),1);
 const legacy=await call("history","router=70&target=google");assert.equal(legacy.body.total,1,"The existing telemetry-ID filter retains its meaning");
 const historicalCollision=await call("history","router_id=70&target=google");assert.deepEqual(historicalCollision.body.rows.map(row=>row.router_id),[700]);assert.equal(historicalCollision.body.summary[0].maximum_loss,75);assert.equal(historicalCollision.body.hourly.reduce((sum,row)=>sum+row.samples,0),1);assert.equal(historicalCollision.body.metadata.records,1);
 assert.equal((await call("history","router_id=7&router=700")).status,403,"Conflicting inventory and telemetry filters cannot broaden the query");
 const all=await call("history","target=google");assert.deepEqual(new Set(all.body.rows.map(row=>row.router_id)),new Set([70,700]));assert.equal(all.body.total,2);assert.equal(all.body.hourly.reduce((sum,row)=>sum+row.samples,0),3);
 const empty=await call("history","router_id=12");assert.equal(empty.status,200);assert.equal(empty.body.total,0);assert.deepEqual(empty.body.rows,[]);assert.deepEqual(empty.body.summary,[]);assert.deepEqual(empty.body.hourly,[]);
 // Large retained histories must not add per-poll rows to the live query plan.
 for(const table of ["network_router_ping_samples","network_custom_ping_samples"]){const key=table.includes("custom")?keys.enabled:"google";sql.prepare(`WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<20000)
  INSERT INTO ${table}(router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp)
  SELECT 70,'retained-'||n,?,'Historical fixture','cache.fixture.invalid','online',99,99,'2020-01-01T00:00:00Z' FROM sequence`).run(key);}
 const retained=await call("live","router_id=7");assert.deepEqual(retained.body.pingSamples,live.body.pingSamples,"40,000 retained samples do not replace or duplicate latest evidence");
 assert.deepEqual(sql.prepare("EXPLAIN QUERY PLAN "+pingQuery).all(70,70).map(row=>row.detail),plan,"Large histories retain target-index seeks rather than per-history scans");
 setPolicy(7,{...collectionPreset(true),ping:false});assert.deepEqual((await call("live","router_id=7")).body.pingSamples,[]);const pingOff=await readRouterLiveReadings(DB,7,await routerCollection(DB,"inventory",7),tenant);assert(!Object.hasOwn(pingOff,"pings"));assert(Object.hasOwn(pingOff,"traffic"));
 sql.prepare("INSERT INTO settings VALUES(?,?)").run("network.collector.control.v1",JSON.stringify({enabled:false,primary_node_id:null,backup_node_id:null,failover_enabled:false,offline_after_seconds:180}));
 assert.deepEqual(await readRouterLiveReadings(DB,7,await routerCollection(DB,"inventory",7),tenant),{});assert.deepEqual((await call("live","router_id=70")).body.pingSamples,[]);
 console.log("PASS Phase2 network queries: actual SQLite/Worker live/history/summary/hourly scoping, inventory-vs-telemetry ID collision, tenant and Branch/POP denial, invalid selections, configured/disabled/edited ping evidence, indexed per-target latest reads across 40,000 retained samples, bounded measured history/zero rates, collection OFF, six open defaults and preserved explicit OFF.");
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>sql.close());
