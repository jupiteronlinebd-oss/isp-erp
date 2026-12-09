import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {createHmac, webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

let transport, requests=0, lastRequest;
function load(path, imports={}) {
  const source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const compiled=ts.transpileModule(source,{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
  assert.equal((compiled.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
  const exports={};
  runInNewContext(compiled.outputText,{exports,module:{exports},URL,Request,Response,Headers,TextEncoder,TextDecoder,
    AbortController,Date,console,setTimeout,clearTimeout,crypto:webcrypto,
    fetch:async(url,options)=>{requests++;lastRequest={url,options};return transport(url,options);},
    require(name){assert.ok(Object.hasOwn(imports,name),"Unexpected import "+name);return imports[name];}
  },{filename:path,timeout:5000});
  return exports;
}
const history=load("app/lib/oracle-history.server.ts");
const env={ORACLE_HISTORY_MODE:"pinned-v1",ORACLE_HISTORY_URL:"https://history.example.test/history/v1",
  ORACLE_HISTORY_SOURCE_ID:"original-db-id",ORACLE_HISTORY_HMAC_KEY:"fixture-only-secret-"+"a".repeat(40)};
const input={tenant:"owner_standalone",routerId:7,interfaceName:"wan",from:"2026-12-07",to:"2026-12-08",minimumThroughId:10};
const sample={period:"2026-12-08",samples:3,average_rx_bps:40,average_tx_bps:80,peak_rx_bps:90,peak_tx_bps:180,
  first_sample:"2026-12-07T18:00:00Z",last_sample:"2026-12-07T23:00:00Z"};
function reply(options, change={}) {
  const request=JSON.parse(options.body);
  return {...request,success:true,coverage:{through_id:10,row_count:4,source_sequence:12},rows:[sample],...change};
}
function goodTransport(url,options){
  assert.equal(url,env.ORACLE_HISTORY_URL);
  assert.equal(options.redirect,"error");
  assert.equal(options.method,"POST");
  const h=options.headers;
  assert.match(h["X-Jupiter-History-Nonce"],/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const signed=h["X-Jupiter-History-Timestamp"]+"\n"+h["X-Jupiter-History-Nonce"]+"\nPOST\n/history/v1\n"+options.body;
  assert.equal(h["X-Jupiter-History-Signature"],createHmac("sha256",env.ORACLE_HISTORY_HMAC_KEY).update(signed).digest("hex"));
  assert.equal(options.body.includes(env.ORACLE_HISTORY_HMAC_KEY),false);
  return Response.json(reply(options));
}
transport=goodTransport;
assert.equal(history.oracleHistoryEnabled({}),false);
assert.equal(history.oracleHistoryEnabled({ORACLE_HISTORY_MODE:"disabled"}),false);
assert.throws(()=>history.oracleHistoryEnabled({ORACLE_HISTORY_MODE:"typo"}),/unavailable/);
assert.deepEqual(JSON.parse(JSON.stringify((await history.readOracleBtrcDaily(env,input)).rows)),[sample]);
const nonce=lastRequest.options.headers["X-Jupiter-History-Nonce"];
await history.readOracleBtrcDaily(env,input);
assert.notEqual(lastRequest.options.headers["X-Jupiter-History-Nonce"],nonce);
for(const change of [
  {ORACLE_HISTORY_MODE:""},{ORACLE_HISTORY_URL:"http://history.example.test/history/v1"},
  {ORACLE_HISTORY_URL:"https://user:secret@history.example.test/history/v1"},
  {ORACLE_HISTORY_URL:"https://history.example.test/history/v1?source=other"},
  {ORACLE_HISTORY_URL:"https://history.example.test/other"},{ORACLE_HISTORY_HMAC_KEY:"short"},
  {ORACLE_HISTORY_SOURCE_ID:""}
]){
  const before=requests;
  await assert.rejects(history.readOracleBtrcDaily({...env,...change},input),/unavailable/);
  assert.equal(requests,before,"Invalid transport configuration makes no request");
}
for(const change of [{tenant:""},{routerId:0},{minimumThroughId:-1},{interfaceName:"\u0000"},{from:"2026-02-30"},{to:"2027-12-31"}]){
  const before=requests;
  await assert.rejects(history.readOracleBtrcDaily(env,{...input,...change}),/unavailable/);
  assert.equal(requests,before,"Invalid scope makes no request");
}
for(const change of [
  {success:false},{tenant_id:"another-tenant"},{source_db_id:"another-source"},{router_id:8},{interface:"foreign"},
  {minimum_through_id:9},{coverage:{through_id:9,row_count:4,source_sequence:12}},
  {coverage:{through_id:10,row_count:2,source_sequence:12}},
  {coverage:{through_id:10,row_count:4,source_sequence:9}},
  {rows:[{...sample,period:"2026-12-09"}]},{rows:[sample,sample]},
  {rows:[{...sample,samples:0}]},{rows:[{...sample,average_rx_bps:"40"}]},
  {rows:[{...sample,average_rx_bps:100}]},{rows:[{...sample,first_sample:"invalid"}]}
]){
  transport=async(_url,options)=>Response.json(reply(options,change));
  await assert.rejects(history.readOracleBtrcDaily(env,input),/unavailable/);
}
for(const response of [new Response("{}",{status:503}),new Response("{}",{headers:{"Content-Type":"text/html"}}),
  new Response("{",{headers:{"Content-Type":"application/json"}}),
  new Response("x".repeat(1024*1024+1),{headers:{"Content-Type":"application/json"}})]){
  transport=async()=>response;
  await assert.rejects(history.readOracleBtrcDaily(env,input),/unavailable/);
}
transport=async()=>{throw new Error("Transport secret must not escape");};
await assert.rejects(history.readOracleBtrcDaily(env,input),error=>error.message==="Oracle history unavailable");
console.log("PASS signed history transport: scoped request, unique nonce, bounded reply, coverage, malformed data and no fallback");

const minimum={network_router_ping_samples:10,network_custom_ping_samples:8};
const filter={routerId:0,target:"",fromMs:null,toMs:null,limit:100,offset:0};
const report={rows:[{id:1,router_id:7,event_id:"event-1",target_key:"google",target_label:"Google",target_address:null,
  source_ip:null,destination_ip:null,wan_interface:null,gateway_ip:null,latency_ms:1,packet_loss:20,
  source_timestamp:"2026-12-07T01:00:00Z",received_at:"2026-12-07T01:00:00Z"}],
  summary:[{target_key:"google",target_label:"Google",incidents:1,average_loss:20,maximum_loss:20,last_occurrence:"2026-12-07T01:00:00Z"}],
  total:1,hourly:[{hour:7,samples:1,loss_events:1,average_loss:20,peak_loss:20}],
  hourlyPeriod:"last_7_days",metadata:{records:1,source_ips:0,gateway_ips:0,destination_ips:0,wan_interfaces:0},limit:100,offset:0};
function packetReply(options,change={}){
  return {...JSON.parse(options.body),success:true,coverage:{network_router_ping_samples:{through_id:10,row_count:10,source_sequence:10},
    network_custom_ping_samples:{through_id:8,row_count:8,source_sequence:8}},report,...change};
}
transport=async(_url,options)=>Response.json(packetReply(options));
const packet=await history.readOraclePacketLoss(env,input.tenant,[{id:7,name:"Canonical name"}],filter,minimum);
assert.equal(packet.rows[0].router_name,"Canonical name");
transport=async(_url,options)=>Response.json(packetReply(options,{report:{...report,
  rows:[{...report.rows[0],raw_payload:"private-data",router_name:"private-data"}],
  summary:[{...report.summary[0],router_name:"private-data"}],hourly:[{...report.hourly[0],raw_payload:"private-data"}]}}));
assert.equal(JSON.stringify(await history.readOraclePacketLoss(env,input.tenant,[{id:7,name:"Allowed"}],filter,minimum)).includes("private-data"),false,
  "Unrecognized remote fields cannot enter staff responses");
for(const change of [{rows:[{...report.rows[0],router_id:8}]},{total:19},{metadata:{...report.metadata,records:0}},
  {rows:[]},{rows:[{...report.rows[0],packet_loss:0}]},{hourlyPeriod:"selected_dates"},{summary:[]},
  {summary:[{...report.summary[0],incidents:2}]},{hourly:[{...report.hourly[0],hour:24}]},
  {hourly:[report.hourly[0],report.hourly[0]]}]){
  transport=async(_url,options)=>Response.json(packetReply(options,{report:{...report,...change}}));
  await assert.rejects(history.readOraclePacketLoss(env,input.tenant,[{id:7,name:"Allowed"}],filter,minimum),/unavailable/);
}
transport=async(_url,options)=>Response.json(packetReply(options,{report:{...report,hourlyPeriod:"selected_dates",hourly:[]}}));
await assert.rejects(history.readOraclePacketLoss(env,input.tenant,[{id:7,name:"Allowed"}],{...filter,fromMs:Date.parse("2026-12-07T00:00:00Z")},minimum),/unavailable/);
transport=async(_url,options)=>Response.json(packetReply(options,{report:{...report,rows:[report.rows[0],report.rows[0]],total:2,
  metadata:{...report.metadata,records:2},summary:[{...report.summary[0],incidents:2}],hourly:[{...report.hourly[0],samples:2,loss_events:2}]}}));
assert.equal((await history.readOraclePacketLoss(env,input.tenant,[{id:7,name:"Allowed"}],filter,minimum)).rows.length,2,
  "Different ping families may retain the same numerical ID; transport never deduplicates by ID");
console.log("PASS packet-loss transport: current authorized identities, coverage and report metadata");

// Execute the actual BTRC loader and its SQL against isolated SQLite data.
// Only session lookup is injected; branch/POP, graph share, tenant ownership,
// export auditing and data selection use the production route statements.
const sqlite=new DatabaseSync(":memory:");
sqlite.exec(`
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 CREATE TABLE network_graph_definitions(id INTEGER PRIMARY KEY,device_type TEXT,device_id INTEGER,enabled INTEGER,interface_name TEXT);
 CREATE TABLE network_graph_btrc_shares(graph_id INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY,router_id INTEGER,interface_name TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 INSERT INTO network_ingest_routers VALUES(7,'Allowed Router',70),(8,'Other Branch',80);
 INSERT INTO erp_mikrotik_routers VALUES(70,1,10),(80,2,20);
 INSERT INTO mikrotik_managed_routers VALUES(70,'owner_standalone');
 INSERT INTO network_graph_definitions VALUES(1,'mikrotik',7,1,'wan'),(2,'mikrotik',8,1,'wan');
 INSERT INTO network_graph_btrc_shares VALUES(1),(2);
 INSERT INTO staff_branch_scopes VALUES(4,1,10);
 INSERT INTO network_traffic_samples VALUES(10,7,'wan',90,180,'2026-12-07T19:00:00Z');
`);
let sourceHistoryReads=0, rawHistoryReads=0;
const db={prepare(sql){if(sql.includes("FROM network_traffic_samples"))rawHistoryReads++;const q=sqlite.prepare(sql);let params=[];return {
  bind(...values){params=values;return this;},async all(){if(sql.includes("AVG(rx_bps)"))sourceHistoryReads++;return{success:true,results:q.all(...params)};},
  async first(){return q.get(...params)||null;},async run(){return{success:true,meta:q.run(...params)};}
};}};
const principal={staffId:4,role:"employee",name:"Fixture",email:"fixture@example.test",permissions:["btrc.traffic_graph.view","btrc.traffic_graph.export"]};
let session=structuredClone(principal), sessionReads=0;
const route=load("app/routes/btrc-traffic-graph.tsx",{
  "react/jsx-runtime":{jsx(){},jsxs(){}},"react-router":{},"../lib/use-ui-language":{},
  "../lib/auth.server":{async getStaffSession(){sessionReads++;return session;},hasPermission:(s,p)=>s.permissions.includes(p)},
  "../lib/installation-identity.server":{installationTenant:async()=>"owner_standalone"},
  "../lib/oracle-history.server":history
});
const routeEnv={...env,DB:db};
function invoke(query="",selectedEnv=routeEnv){return route.loader({context:{cloudflare:{env:selectedEnv}},request:new Request("https://erp.example.test/reports/btrc-traffic-graph?router_id=7&interface=wan&from=2026-12-07&to=2026-12-08"+query)});}
transport=goodTransport;
const beforeAuth=sessionReads;
const output=await invoke();
assert.equal(output.samples[0].average_rx_bps,40);
assert.equal(sourceHistoryReads,0,"Oracle read never substitutes source tail data");
assert.equal(sessionReads-beforeAuth,2,"Session is rechecked after remote read");
const csv=await invoke("&format=csv");
assert.equal(csv.status,200);
assert.match(await csv.text(),/Period \(Asia\/Dhaka\)/);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
assert.equal(JSON.parse(sqlite.prepare("SELECT after_json FROM erp_audit_logs").get().after_json).source,"oracle:network_traffic_samples");
session={...principal,permissions:["btrc.traffic_graph.view"]};
const beforeDenied=requests;
await assert.rejects(invoke("&format=csv"),error=>error.status===403);
assert.equal(requests,beforeDenied,"Denied export makes no remote history request");
session=structuredClone(principal);
session={...principal,role:"admin"};
transport=async(url,options)=>{const reply=goodTransport(url,options);session={...principal,permissions:["btrc.traffic_graph.view"]};return reply;};
const downgraded=await invoke();
assert.deepEqual(Array.from(downgraded.routers,row=>row.id),[7],"Post-read selectors use the current branch-scoped role");
assert.equal(downgraded.exportAllowed,false,"Post-read export control uses the current permission set");
session=structuredClone(principal);
transport=async(url,options)=>{const reply=goodTransport(url,options);sqlite.exec("DELETE FROM network_graph_btrc_shares WHERE graph_id=1");return reply;};
await assert.rejects(invoke(),error=>error.status===403);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1,"Revocation cannot write export audit or release data");
sqlite.exec("INSERT INTO network_graph_btrc_shares VALUES(1)");
session={...principal,role:"admin"};
transport=async(url,options)=>{const reply=goodTransport(url,options);sqlite.exec("DELETE FROM erp_mikrotik_routers WHERE id=70; UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=70");return reply;};
await assert.rejects(invoke(),error=>error.status===403,"Orphaned inventory cannot conceal a newly foreign ownership binding");
sqlite.exec("INSERT INTO erp_mikrotik_routers VALUES(70,1,10); UPDATE mikrotik_managed_routers SET tenant_id='owner_standalone' WHERE router_id=70");
session=structuredClone(principal);
transport=async(url,options)=>{const reply=goodTransport(url,options);session=null;return reply;};
await assert.rejects(invoke(),error=>error.status===403);
session=structuredClone(principal);
transport=async()=>{throw Error("fixture outage");};
await assert.rejects(invoke(),error=>error.status===503);
assert.equal(sourceHistoryReads,0,"An Oracle outage never falls back to incomplete D1 history");
transport=()=>{throw Error("Disabled mode must not call Oracle");};
const legacy=await invoke("",{DB:db});
assert.equal(legacy.samples[0].average_rx_bps,90);
assert.equal(sourceHistoryReads,1,"Default mode preserves the existing D1 query");
session={...principal,permissions:[]};
await assert.rejects(invoke(),error=>error.status===403);
session=structuredClone(principal);
sqlite.exec("UPDATE staff_branch_scopes SET branch_id=2 WHERE staff_id=4");
await assert.rejects(invoke(),error=>error.status===403);
// The same actual BTRC loader must use the authenticated primary snapshot,
// not the old raw history MAX. The response is a synthetic signed receiver
// fixture; the canonical frontier, permissions and audit use actual SQLite.
sqlite.exec("UPDATE staff_branch_scopes SET branch_id=1 WHERE staff_id=4");
session=structuredClone(principal);
sqlite.exec(history.ORACLE_PRIMARY_FRONTIER_SCHEMA);
const primaryVector=[[10,10,10],[8,8,8],[11,4,18]];
const primaryDigest="b".repeat(64);
const generation="btrc-fixture", seal="a".repeat(64);
for(const [i,family] of ["router_ping","custom_ping","traffic"].entries())
  sqlite.prepare("INSERT INTO jupiter_history_frontier VALUES(?,?,?,?,?,?,?,?)").run(
    family,input.tenant,env.ORACLE_HISTORY_SOURCE_ID,generation,...primaryVector[i],primaryDigest);
db.withSession=mode=>{assert.equal(mode,"first-primary");return db;};
const primaryRouteEnv={...routeEnv,ORACLE_HISTORY_MODE:"disabled",ORACLE_HISTORY_PRIMARY_MODE:"sealed-v1",
  ORACLE_HISTORY_PRIMARY_GENERATION_ID:generation,ORACLE_HISTORY_PRIMARY_SEAL:seal};
const primaryHash=async value=>Buffer.from(await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(value))).toString("hex");
async function primaryBtrcReply(options,alter=()=>{}){
  const body=JSON.parse(options.body),headers=options.headers;
  assert.equal(body.operation,"primary_read");
  assert.equal(body.read.operation,"btrc_daily");
  assert.equal(body.read.minimum_through_id,11);
  assert.equal(body.read.router_id,7);
  assert.equal(body.read.interface,"wan");
  assert.deepEqual(body.canonical_vector,primaryVector);
  assert.equal(body.canonical_digest,primaryDigest);
  assert.equal(body.generation,generation);assert.equal(body.seal,seal);
  const signed=headers["X-Jupiter-History-Timestamp"]+"\n"+headers["X-Jupiter-History-Nonce"]+"\nPOST\n/history/v1\n"+options.body;
  assert.equal(headers["X-Jupiter-History-Signature"],createHmac("sha256",env.ORACLE_HISTORY_HMAC_KEY).update(signed).digest("hex"));
  const result={version:1,tenant_id:body.tenant_id,source_db_id:body.source_db_id,...body.read,
    success:true,coverage:{through_id:11,row_count:4,source_sequence:18},rows:[sample]};
  alter(result);
  const payload=JSON.stringify(result);
  const proof=JSON.stringify([1,body.tenant_id,body.source_db_id,body.generation,body.seal,await primaryHash(options.body),
    headers["X-Jupiter-History-Timestamp"],headers["X-Jupiter-History-Nonce"],body.canonical_digest,body.canonical_vector,await primaryHash(payload)]);
  return {...body,success:true,read_payload:payload,read_proof:proof,read_mac:createHmac("sha256",env.ORACLE_HISTORY_HMAC_KEY)
    .update("jupiter-history-primary-read-v1\n"+proof).digest("hex")};
}
const beforePrimaryRaw=rawHistoryReads;
const beforePrimaryAudit=sqlite.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n;
transport=async(_url,options)=>Response.json(await primaryBtrcReply(options));
assert.deepEqual(JSON.parse(JSON.stringify((await invoke("",primaryRouteEnv)).samples)),[sample]);
const primaryCsv=await invoke("&format=csv",primaryRouteEnv);
assert.equal(primaryCsv.status,200);
assert.match(await primaryCsv.text(),/Period \(Asia\/Dhaka\)/);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,beforePrimaryAudit+1);
for(const alter of [
  r=>r.coverage.through_id=10,r=>r.coverage.source_sequence=11,r=>r.coverage.row_count=5,
  r=>r.rows=[{...sample,period:"2026-12-09"}]
]){
  transport=async(_url,options)=>Response.json(await primaryBtrcReply(options,alter));
  await assert.rejects(invoke("",primaryRouteEnv),error=>error.status===503);
}
transport=async(_url,options)=>Response.json({...await primaryBtrcReply(options),read_mac:"0".repeat(64)});
await assert.rejects(invoke("",primaryRouteEnv),error=>error.status===503);
for(const change of [
  {ORACLE_HISTORY_PRIMARY_SEAL:undefined},{ORACLE_HISTORY_PRIMARY_SEAL:"invalid"},
  {ORACLE_HISTORY_MODE:"pinned-v1"},{RAW_HISTORY_SOURCE_MODE:"retained-source-v1"},
  {ORACLE_HISTORY_PRIMARY_MODE:"disabled"}
]){
  const before=requests;
  await assert.rejects(invoke("",{...primaryRouteEnv,...change}),error=>error.status===503);
  assert.equal(requests,before);
}
transport=async(_url,options)=>{const result=await primaryBtrcReply(options);session=null;return Response.json(result);};
await assert.rejects(invoke("&format=csv",primaryRouteEnv),error=>error.status===403);
session=structuredClone(principal);
transport=async(_url,options)=>{const result=await primaryBtrcReply(options);sqlite.exec("DELETE FROM network_graph_btrc_shares WHERE graph_id=1");return Response.json(result);};
await assert.rejects(invoke("&format=csv",primaryRouteEnv),error=>error.status===403);
sqlite.exec("INSERT INTO network_graph_btrc_shares VALUES(1)");
transport=async(_url,options)=>{const result=await primaryBtrcReply(options);sqlite.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run("c".repeat(64));return Response.json(result);};
await assert.rejects(invoke("",primaryRouteEnv),error=>error.status===503);
sqlite.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run(primaryDigest);
transport=async()=>{throw Error("fixture outage");};
await assert.rejects(invoke("",primaryRouteEnv),error=>error.status===503);
assert.equal(rawHistoryReads,beforePrimaryRaw,"No primary read, denial or error may select raw history");
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,beforePrimaryAudit+1);
console.log("PASS actual BTRC primary route: canonical snapshot, signed transport, scope, audit and no raw fallback");
sqlite.close();
console.log("PASS actual BTRC loader: branch/share scope, signed Oracle read, permission recheck, CSV/audit, outage and default D1 path");

// Compile the unchanged complete packet-loss handler declaration from the actual
// Worker source, with its transport and authorization dependencies injected.
const workerSource=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const ast=ts.createSourceFile("workers/app.ts",workerSource,ts.ScriptTarget.Latest,true);
const handlerNode=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==="handlePacketLossHistory");
assert.ok(handlerNode,"Actual packet-loss Worker handler must exist");
const handlerCode=ts.transpileModule(handlerNode.getFullText(ast)+"\nexport {handlePacketLossHistory};",{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText;
const packetDb=new DatabaseSync(":memory:");
packetDb.exec(`
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 CREATE TABLE network_router_ping_samples(id INTEGER PRIMARY KEY);
 CREATE TABLE network_custom_ping_samples(id INTEGER PRIMARY KEY);
 INSERT INTO network_ingest_routers VALUES(7,'Canonical Router',70),(8,'Other Router',80);
 INSERT INTO erp_mikrotik_routers VALUES(70,1,10,1),(80,2,20,1);
 INSERT INTO mikrotik_managed_routers VALUES(70,'owner_standalone'),(80,'owner_standalone');
 INSERT INTO network_router_ping_samples VALUES(10);
 INSERT INTO network_custom_ping_samples VALUES(8);
`);
let currentBranch=1, packetSession={...principal,permissions:["network.mikrotik.view"]}, legacyReads=0,packetRawReads=0,packetScopeFailure=false;
const packetD1={prepare(sql){if(/FROM network_(router|custom)_ping_samples/.test(sql))packetRawReads++;const q=packetDb.prepare(sql);let params=[];return{
  bind(...values){params=values;return this;},async all(){if(packetScopeFailure&&sql.includes("FROM network_ingest_routers r LEFT JOIN"))return{success:false,results:[]};return{success:true,results:q.all(...params)};},async first(){return q.get(...params)||null;}
};}};
const packetExports={};
runInNewContext(handlerCode,{exports:packetExports,module:{exports:packetExports},Request,Response,URL,Date,console,
  networkIsAdmin:s=>s.role==="admin"||s.role==="super_admin",hasPermission:(s,p)=>s.permissions.includes(p),
  tenantForWorkspace:async()=>"owner_standalone",hardwareAccess:async()=>({head:false,branch:currentBranch}),
  hardwareAllowed:(access,_permission,branch)=>branch===access.branch,
  getStaffSession:async()=>packetSession,oracleRecordedHistoryMode:history.oracleRecordedHistoryMode,pinOraclePrimaryReader:history.pinOraclePrimaryReader,readOraclePacketLoss:history.readOraclePacketLoss,
  readPacketLossHistory:async()=>{legacyReads++;return{success:true,legacy:true};}
},{filename:"workers/app.ts:handlePacketLossHistory",timeout:5000});
const invokePacket=(query="",selectedEnv={...env,DB:packetD1})=>packetExports.handlePacketLossHistory(
  new Request("https://erp.example.test/api/network-ingest/packet-loss?router=7"+query),selectedEnv,{...principal,permissions:["network.mikrotik.view"]});
transport=async(_url,options)=>Response.json(packetReply(options));
let packetResponse=await invokePacket();
assert.equal(packetResponse.status,200);
assert.equal((await packetResponse.json()).rows[0].router_name,"Canonical Router");
assert.equal(legacyReads,0);
transport=async(_url,options)=>{currentBranch=2;return Response.json(packetReply(options));};
assert.equal((await invokePacket()).status,403,"Revoked current hardware scope denies historical records");
currentBranch=1;
transport=async(_url,options)=>{packetDb.exec("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=70");return Response.json(packetReply(options));};
assert.equal((await invokePacket("&router_id=70")).status,403,"Selected inventory archived during remote IO no longer authorizes history");
packetDb.exec("UPDATE erp_mikrotik_routers SET is_active=1 WHERE id=70");
transport=async(_url,options)=>{packetSession=null;return Response.json(packetReply(options));};
assert.equal((await invokePacket()).status,403,"Revoked staff session denies historical records");
packetSession={...principal,permissions:["network.mikrotik.view"]};
transport=async(_url,options)=>Response.json(packetReply(options,{report:{...report,rows:[{...report.rows[0],router_id:8}]}}));
assert.equal((await invokePacket()).status,503,"Foreign history response cannot leak records");
transport=async()=>{throw Error("fixture outage");};
assert.equal((await invokePacket()).status,503);
assert.equal(legacyReads,0,"Remote failure cannot use a partial source report");
assert.equal((await invokePacket("&router_id=80")).status,403,"Inventory scope is checked before reading history");
const packetLegacy=await invokePacket("",{DB:packetD1});
assert.equal(packetLegacy.status,200);
assert.equal((await packetLegacy.json()).legacy,true);
assert.equal(legacyReads,1);
// Actual Worker packet-loss path using a signed synthetic primary response and
// the current canonical SQLite frontier. The retired raw source is not read.
packetDb.exec(history.ORACLE_PRIMARY_FRONTIER_SCHEMA);
const packetVector=[[10,10,10],[8,8,8],[0,0,0]],packetDigest="b".repeat(64),packetGeneration="packet-fixture",packetSeal="a".repeat(64);
for(const [i,family] of ["router_ping","custom_ping","traffic"].entries())
  packetDb.prepare("INSERT INTO jupiter_history_frontier VALUES(?,?,?,?,?,?,?,?)").run(
    family,input.tenant,env.ORACLE_HISTORY_SOURCE_ID,packetGeneration,...packetVector[i],packetDigest);
packetD1.withSession=mode=>{assert.equal(mode,"first-primary");return packetD1;};
const packetPrimaryEnv={...env,DB:packetD1,ORACLE_HISTORY_MODE:"disabled",ORACLE_HISTORY_PRIMARY_MODE:"sealed-v1",
  ORACLE_HISTORY_PRIMARY_GENERATION_ID:packetGeneration,ORACLE_HISTORY_PRIMARY_SEAL:packetSeal};
async function primaryPacketReply(options,alter=()=>{}){
  const body=JSON.parse(options.body),headers=options.headers;
  assert.equal(body.operation,"primary_read");assert.equal(body.read.operation,"packet_loss");
  assert.deepEqual(body.read.minimum_through_ids,minimum);assert.deepEqual(body.read.router_ids,[7]);
  assert.equal(body.generation,packetGeneration);assert.equal(body.seal,packetSeal);
  assert.deepEqual(body.canonical_vector,packetVector);assert.equal(body.canonical_digest,packetDigest);
  const signed=headers["X-Jupiter-History-Timestamp"]+"\n"+headers["X-Jupiter-History-Nonce"]+"\nPOST\n/history/v1\n"+options.body;
  assert.equal(headers["X-Jupiter-History-Signature"],createHmac("sha256",env.ORACLE_HISTORY_HMAC_KEY).update(signed).digest("hex"));
  const inner={version:1,tenant_id:body.tenant_id,source_db_id:body.source_db_id,...body.read,
    success:true,coverage:{network_router_ping_samples:{through_id:10,row_count:10,source_sequence:10},
      network_custom_ping_samples:{through_id:8,row_count:8,source_sequence:8}},report:JSON.parse(JSON.stringify(report))};
  alter(inner);
  const payload=JSON.stringify(inner);
  const proof=JSON.stringify([1,body.tenant_id,body.source_db_id,body.generation,body.seal,await primaryHash(options.body),
    headers["X-Jupiter-History-Timestamp"],headers["X-Jupiter-History-Nonce"],body.canonical_digest,body.canonical_vector,await primaryHash(payload)]);
  return {...body,success:true,read_payload:payload,read_proof:proof,read_mac:createHmac("sha256",env.ORACLE_HISTORY_HMAC_KEY)
    .update("jupiter-history-primary-read-v1\n"+proof).digest("hex")};
}
const packetBeforePrimary=packetRawReads;
transport=async(_url,o)=>Response.json(await primaryPacketReply(o));
const sealedPacket=await invokePacket("",packetPrimaryEnv);
assert.equal(sealedPacket.status,200);assert.equal((await sealedPacket.json()).rows[0].router_name,"Canonical Router");
const beforeScopeFailure=requests;packetScopeFailure=true;
assert.equal((await invokePacket("",packetPrimaryEnv)).status,503);
assert.equal(requests,beforeScopeFailure,"Failed scope SELECT cannot become an empty authorized report");
packetScopeFailure=false;
transport=async(_url,o)=>{const result=await primaryPacketReply(o);packetScopeFailure=true;return Response.json(result);};
assert.equal((await invokePacket("",packetPrimaryEnv)).status,503);
packetScopeFailure=false;
// Changing the canonical mapping within the same allowed Branch must still
// revoke an in-flight history read rather than silently authorize old data.
packetDb.exec("INSERT INTO erp_mikrotik_routers VALUES(71,1,10,1);INSERT INTO mikrotik_managed_routers VALUES(71,'owner_standalone')");
for(const mutation of ["UPDATE network_ingest_routers SET mikrotik_router_id=71 WHERE id=7","UPDATE erp_mikrotik_routers SET pop_id=11 WHERE id=70"]){
  transport=async(_url,o)=>{const result=await primaryPacketReply(o);packetDb.exec(mutation);return Response.json(result);};
  assert.equal((await invokePacket("",packetPrimaryEnv)).status,403);
  packetDb.exec("UPDATE network_ingest_routers SET mikrotik_router_id=70 WHERE id=7;UPDATE erp_mikrotik_routers SET pop_id=10 WHERE id=70");
}
transport=async(_url,o)=>{const result=await primaryPacketReply(o);packetDb.exec("UPDATE network_ingest_routers SET name='Renamed Router' WHERE id=7");return Response.json(result);};
const renamedPacket=await invokePacket("",packetPrimaryEnv);
assert.equal(renamedPacket.status,200);assert.equal((await renamedPacket.json()).rows[0].router_name,"Renamed Router");
packetDb.exec("UPDATE network_ingest_routers SET name='Canonical Router' WHERE id=7");

for(const alter of [r=>r.coverage.network_router_ping_samples.through_id=9,r=>r.coverage.network_custom_ping_samples.row_count=7,
  r=>r.coverage.network_custom_ping_samples.source_sequence=9,r=>r.report.rows[0].router_id=8]){
  transport=async(_url,o)=>Response.json(await primaryPacketReply(o,alter));
  assert.equal((await invokePacket("",packetPrimaryEnv)).status,503);
}
transport=async(_url,o)=>Response.json({...await primaryPacketReply(o),read_mac:"0".repeat(64)});
assert.equal((await invokePacket("",packetPrimaryEnv)).status,503);
for(const change of [{ORACLE_HISTORY_PRIMARY_SEAL:undefined},{ORACLE_HISTORY_PRIMARY_SEAL:"bad"},
  {ORACLE_HISTORY_MODE:"pinned-v1"},{RAW_HISTORY_SOURCE_MODE:"retained-source-v1"}]){
  const count=requests;assert.equal((await invokePacket("",{...packetPrimaryEnv,...change})).status,503);assert.equal(requests,count);
}
for(const mutation of [()=>{currentBranch=2;},()=>{packetSession=null;},
  ()=>{packetDb.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=70");}]){
  transport=async(_url,o)=>{const result=await primaryPacketReply(o);mutation();return Response.json(result);};
  assert.equal((await invokePacket("",packetPrimaryEnv)).status,403);
  currentBranch=1;packetSession={...principal,permissions:["network.mikrotik.view"]};
  packetDb.exec("UPDATE mikrotik_managed_routers SET tenant_id='owner_standalone' WHERE router_id=70");
}
transport=async(_url,o)=>{const result=await primaryPacketReply(o);packetDb.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run("c".repeat(64));return Response.json(result);};
assert.equal((await invokePacket("",packetPrimaryEnv)).status,503);
packetDb.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run(packetDigest);
transport=async()=>{throw Error("fixture outage");};
assert.equal((await invokePacket("",packetPrimaryEnv)).status,503);
assert.equal(packetRawReads,packetBeforePrimary,"Primary Packet Loss never reads retired D1 history");
assert.equal(legacyReads,1,"Primary failure never selects the raw legacy report");
console.log("PASS sealed Packet Loss Worker: exact canonical frontier, scope, proof, revocation, drift and no D1 fallback");
packetDb.close();
console.log("PASS actual packet-loss Worker handler: router/inventory scope, fresh session/RBAC, isolated data and default D1 path");

const gatewayInput={tenant:"owner_standalone",routerIds:[7],minimumThroughId:10,asOfMs:Date.parse("2026-12-08T00:00:00Z")};
function gatewayReply(options,change={}){
  const body=JSON.parse(options.body);
  return {...body,success:true,coverage:{through_id:10,row_count:5,source_sequence:10},rows:[{
    router_id:7,target_label:"Gateway",samples:3,availability:66.67,latency:20,loss:10,
    last_seen:new Date(body.as_of_ms-60000).toISOString()
  }],...change};
}
transport=async(_url,options)=>Response.json(gatewayReply(options));
assert.equal((await history.readOracleGatewaySla(env,gatewayInput))[0].samples,3);
for(const change of [{routerIds:[]},{routerIds:[7,7]},{routerIds:[0]},{routerIds:["7"]},
  {minimumThroughId:-1},{asOfMs:-1},{asOfMs:1.5},{asOfMs:8_000_000_000_000_001}]){
  const before=requests;
  await assert.rejects(history.readOracleGatewaySla(env,{...gatewayInput,...change}),/unavailable/);
  assert.equal(requests,before,"Invalid gateway scope cannot invoke Oracle");
}
const gatewaySample=gatewayReply({body:JSON.stringify({as_of_ms:gatewayInput.asOfMs})}).rows[0];
for(const change of [{router_ids:[8]},{tenant_id:"foreign"},{coverage:{through_id:9,row_count:5,source_sequence:10}},
  {rows:[{...gatewaySample,router_id:8}]},{rows:[gatewaySample,gatewaySample]},
  {rows:[{...gatewaySample,samples:6}]},{rows:[{...gatewaySample,samples:0}]},
  {rows:[{...gatewaySample,availability:101}]},{rows:[{...gatewaySample,latency:-1}]},
  {rows:[{...gatewaySample,loss:101}]},{rows:[{...gatewaySample,last_seen:"not-a-date"}]},
  {rows:[{...gatewaySample,last_seen:"2026-12-06T23:59:59Z"}]},
  {rows:[{...gatewaySample,last_seen:"2026-12-08T00:00:01Z"}]}]){
  transport=async(_url,options)=>Response.json(gatewayReply(options,change));
  await assert.rejects(history.readOracleGatewaySla(env,gatewayInput),/unavailable/);
}
transport=async(_url,options)=>Response.json(gatewayReply(options,{rows:[{...gatewaySample,
  availability:null,latency:null,loss:null,last_seen:"2026-12-08T00:00:00.999Z",raw_payload:"private"}]}));
const nullGateway=(await history.readOracleGatewaySla(env,gatewayInput))[0];
assert.equal(nullGateway.loss,null,"Missing measured values remain null");
assert.equal("raw_payload" in nullGateway,false,"Unexpected remote fields are not exposed");
console.log("PASS gateway SLA transport: signed scope, coverage, original second-level time boundaries and bounded measured values");

// Run the actual upstream loader and administrator gate against SQLite. Only
// identity/session lookup and the optional feature switch are injected.
const gatewayDb=new DatabaseSync(":memory:");
gatewayDb.exec(`
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT);
 CREATE TABLE switch_snmp_ports_latest(device_id INTEGER,if_index INTEGER,if_name TEXT,status TEXT,source_timestamp TEXT,rx_bps REAL,tx_bps REAL);
 CREATE TABLE upstream_failover_rules(tenant_id TEXT,rule_key TEXT,label TEXT,enabled INTEGER,revision INTEGER,
   primary_device INTEGER,primary_if INTEGER,backup_device INTEGER,backup_if INTEGER,ceiling_mbps REAL);
 CREATE TABLE upstream_failover_receipts(tenant_id TEXT,rule_key TEXT,revision INTEGER,state TEXT,observed_at TEXT,source_stamp TEXT);
 CREATE TABLE network_router_ping_samples(id INTEGER PRIMARY KEY,router_id INTEGER,target_key TEXT,target_label TEXT,
   status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT);
 INSERT INTO network_ingest_routers VALUES(7,70,1),(8,80,1),(9,90,0);
 INSERT INTO mikrotik_managed_routers VALUES(70,'owner_standalone'),(80,'foreign'),(90,'owner_standalone');
 INSERT INTO network_router_ping_samples VALUES(10,7,'gateway','Gateway','online',90,0,datetime('now','-1 hour'));
`);
let gatewayTenant="owner_standalone",gatewayFeature=true,gatewayLegacyReads=0,gatewayRawReads=0;
const admin={...principal,role:"admin",permissions:["network.nms.devices.manage"]};
let gatewaySession={...admin};
const authRequests=[];
const gatewayD1={prepare(sql){if(sql.includes("FROM network_router_ping_samples"))gatewayRawReads++;const q=gatewayDb.prepare(sql);let parameters=[];return{
  bind(...values){parameters=values;return this;},async all(){if(sql.includes("SUM(s.status='online')"))gatewayLegacyReads++;return{success:true,results:q.all(...parameters)};},
  async first(){return q.get(...parameters)||null;}
};}};
const upstream=load("app/lib/upstream-failover.server.ts",{
  "./auth.server":{getStaffSession:async(_env,req)=>{authRequests.push(req);return gatewaySession;},hasPermission:(s,p)=>s.permissions.includes(p)},
  "./installation-identity.server":{installationTenant:async()=>gatewayTenant}
});
const gatewayRoute=load("app/routes/settings.upstream-failover.tsx",{
  "react/jsx-runtime":{jsx(){},jsxs(){}},"react-router":{},"react":{},"../components/expired-portal.css":{},
  "../lib/auth.server":{isSameOrigin:()=>true},
  "../lib/enterprise-controls.server":{featureEnabled:async()=>gatewayFeature},
  "../lib/installation-identity.server":{installationTenant:async()=>gatewayTenant},
  "../lib/upstream-failover.server":upstream,"../lib/oracle-history.server":history
});
const gatewayEnv={...env,DB:gatewayD1};
const invokeGateway=(selectedEnv=gatewayEnv)=>gatewayRoute.loader({context:{cloudflare:{env:selectedEnv}},
  request:new Request("https://erp.example.test/settings/upstream-failover")});
transport=async(_url,options)=>{
  assert.deepEqual(JSON.parse(options.body).router_ids,[7],"Only active canonical installation routers are signed");
  return Response.json(gatewayReply(options));
};
let gatewayResult=await invokeGateway();
assert.equal(gatewayResult.sla[0].samples,3);
assert.equal(gatewayLegacyReads,0);
assert.equal(authRequests.length,2);
assert.notEqual(authRequests[0],authRequests[1],"Post-read admin gate receives a fresh request without a stale auth cache");
for(const mutation of [
  ()=>{gatewaySession=null;},()=>{gatewaySession={...admin,staffId:99};},
  ()=>{gatewaySession={...admin,permissions:[]};},()=>{gatewayTenant="changed";},
  ()=>{gatewayFeature=false;},
  ()=>{gatewayDb.exec("INSERT INTO staff_branch_scopes VALUES(4,1)");},
  ()=>{gatewayDb.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=7");},
  ()=>{gatewayDb.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=70");}
]){
  transport=async(_url,options)=>{const reply=gatewayReply(options);mutation();return Response.json(reply);};
  await assert.rejects(invokeGateway(),error=>[401,403].includes(error.status),"Revocation during Oracle IO denies release");
  gatewaySession={...admin};gatewayTenant="owner_standalone";gatewayFeature=true;
  gatewayDb.exec("DELETE FROM staff_branch_scopes;UPDATE network_ingest_routers SET is_active=1 WHERE id=7;UPDATE mikrotik_managed_routers SET tenant_id='owner_standalone' WHERE router_id=70");
}
gatewaySession={...admin,role:"employee"};
let beforeGateway=requests;
await assert.rejects(invokeGateway(),error=>error.status===403);
assert.equal(requests,beforeGateway,"Denied administrator scope performs no remote history request");
gatewaySession={...admin};
transport=async()=>{throw Error("fixture outage");};
await assert.rejects(invokeGateway(),error=>error.status===503);
assert.equal(gatewayLegacyReads,0,"Oracle failure cannot report only the D1 tail as complete SLA");
gatewayDb.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=7");
beforeGateway=requests;
assert.equal((await invokeGateway()).sla.length,0);
assert.equal(requests,beforeGateway,"Empty authorized router set performs no remote request");
gatewayDb.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=7");
gatewayFeature=false;
assert.equal((await invokeGateway()).sla,null);
assert.equal(requests,beforeGateway,"Disabled SLA feature remains hidden and performs no history request");
gatewayFeature=true;
gatewayResult=await invokeGateway({DB:gatewayD1});
assert.equal(gatewayResult.sla[0].samples,1);
assert.equal(gatewayResult.sla[0].latency,90);
assert.equal(gatewayLegacyReads,1,"Default mode executes the original D1 aggregation");
// Actual upstream loader with synthetic authenticated primary reply and real
// canonical SQLite frontier, scope and session checks. No raw D1 history read.
gatewayDb.exec(history.ORACLE_PRIMARY_FRONTIER_SCHEMA);
const gatewayVector=[[11,5,17],[8,8,8],[10,4,12]],gatewayDigest="b".repeat(64),gatewayGeneration="gateway-fixture",gatewaySeal="a".repeat(64);
for(const [i,family] of ["router_ping","custom_ping","traffic"].entries())
  gatewayDb.prepare("INSERT INTO jupiter_history_frontier VALUES(?,?,?,?,?,?,?,?)").run(
    family,gatewayTenant,env.ORACLE_HISTORY_SOURCE_ID,gatewayGeneration,...gatewayVector[i],gatewayDigest);
gatewayD1.withSession=mode=>{assert.equal(mode,"first-primary");return gatewayD1;};
const gatewayPrimaryEnv={...gatewayEnv,ORACLE_HISTORY_MODE:"disabled",ORACLE_HISTORY_PRIMARY_MODE:"sealed-v1",
  ORACLE_HISTORY_PRIMARY_GENERATION_ID:gatewayGeneration,ORACLE_HISTORY_PRIMARY_SEAL:gatewaySeal};
async function primaryGatewayReply(options,alter=()=>{}){
  const body=JSON.parse(options.body),headers=options.headers;
  assert.equal(body.operation,"primary_read");assert.equal(body.read.operation,"gateway_sla");
  assert.equal(body.read.minimum_through_id,11);assert.deepEqual(body.read.router_ids,[7]);
  assert.equal(body.generation,gatewayGeneration);assert.equal(body.seal,gatewaySeal);
  assert.deepEqual(body.canonical_vector,gatewayVector);assert.equal(body.canonical_digest,gatewayDigest);
  const signed=headers["X-Jupiter-History-Timestamp"]+"\n"+headers["X-Jupiter-History-Nonce"]+"\nPOST\n/history/v1\n"+options.body;
  assert.equal(headers["X-Jupiter-History-Signature"],createHmac("sha256",env.ORACLE_HISTORY_HMAC_KEY).update(signed).digest("hex"));
  const result={version:1,tenant_id:body.tenant_id,source_db_id:body.source_db_id,...body.read,
    success:true,coverage:{through_id:11,row_count:5,source_sequence:17},rows:[{router_id:7,target_label:"Gateway",samples:3,
      availability:66.67,latency:20,loss:10,last_seen:new Date(body.read.as_of_ms-60000).toISOString()}]};
  alter(result);const payload=JSON.stringify(result);
  const proof=JSON.stringify([1,body.tenant_id,body.source_db_id,body.generation,body.seal,await primaryHash(options.body),
    headers["X-Jupiter-History-Timestamp"],headers["X-Jupiter-History-Nonce"],body.canonical_digest,body.canonical_vector,await primaryHash(payload)]);
  return {...body,success:true,read_payload:payload,read_proof:proof,read_mac:createHmac("sha256",env.ORACLE_HISTORY_HMAC_KEY)
    .update("jupiter-history-primary-read-v1\n"+proof).digest("hex")};
}
const gatewayBeforePrimary=gatewayRawReads;
transport=async(_url,o)=>Response.json(await primaryGatewayReply(o));
assert.equal((await invokeGateway(gatewayPrimaryEnv)).sla[0].samples,3);
for(const alter of [r=>r.coverage.through_id=10,r=>r.coverage.source_sequence=11,r=>r.coverage.row_count=6,
  r=>r.rows[0].router_id=8,r=>r.rows[0].loss=101]){
  transport=async(_url,o)=>Response.json(await primaryGatewayReply(o,alter));
  await assert.rejects(invokeGateway(gatewayPrimaryEnv),error=>error.status===503);
}
transport=async(_url,o)=>Response.json({...await primaryGatewayReply(o),read_mac:"0".repeat(64)});
await assert.rejects(invokeGateway(gatewayPrimaryEnv),error=>error.status===503);
for(const change of [{ORACLE_HISTORY_PRIMARY_SEAL:undefined},{ORACLE_HISTORY_PRIMARY_SEAL:"bad"},
  {ORACLE_HISTORY_MODE:"pinned-v1"},{RAW_HISTORY_SOURCE_MODE:"retained-source-v1"},{ORACLE_HISTORY_PRIMARY_MODE:"disabled"}]){
  const count=requests;await assert.rejects(invokeGateway({...gatewayPrimaryEnv,...change}),error=>error.status===503);assert.equal(requests,count);
}
for(const mutation of [()=>{gatewaySession=null;},()=>{gatewaySession={...admin,staffId:99};},
  ()=>{gatewaySession={...admin,permissions:[]};},()=>{gatewayTenant="changed";},()=>{gatewayFeature=false;},
  ()=>{gatewayDb.exec("INSERT INTO staff_branch_scopes VALUES(4,1)");},
  ()=>{gatewayDb.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=7");},
  ()=>{gatewayDb.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=70");}]){
  transport=async(_url,o)=>{const response=await primaryGatewayReply(o);mutation();return Response.json(response);};
  await assert.rejects(invokeGateway(gatewayPrimaryEnv),error=>[401,403].includes(error.status));
  gatewaySession={...admin};gatewayTenant="owner_standalone";gatewayFeature=true;
  gatewayDb.exec("DELETE FROM staff_branch_scopes;UPDATE network_ingest_routers SET is_active=1 WHERE id=7;UPDATE mikrotik_managed_routers SET tenant_id='owner_standalone' WHERE router_id=70");
}
transport=async(_url,o)=>{const response=await primaryGatewayReply(o);gatewayDb.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run("c".repeat(64));return Response.json(response);};
await assert.rejects(invokeGateway(gatewayPrimaryEnv),error=>error.status===503);
gatewayDb.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run(gatewayDigest);
transport=async()=>{throw Error("fixture outage");};
await assert.rejects(invokeGateway(gatewayPrimaryEnv),error=>error.status===503);
gatewayDb.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=7");
const gatewayBeforeEmpty=requests;assert.equal((await invokeGateway(gatewayPrimaryEnv)).sla.length,0);assert.equal(requests,gatewayBeforeEmpty);
gatewayDb.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=7");
gatewayFeature=false;assert.equal((await invokeGateway(gatewayPrimaryEnv)).sla,null);assert.equal(requests,gatewayBeforeEmpty);gatewayFeature=true;
assert.equal(gatewayRawReads,gatewayBeforePrimary,"Primary gateway paths never select old D1 raw history");
console.log("PASS actual upstream primary loader: canonical snapshot, signed response, current scope, outage and no raw fallback");
gatewayDb.close();
console.log("PASS actual upstream SLA loader: installation admin, active-router ownership, fresh authorization, outage, feature switch and unchanged default SQL");

// Source-only primary receipt/three-row CAS fixture. The production source
// helper is executed, but all writes go to isolated local SQLite, not D1.
{
  const key="fixture-only-key-"+"a".repeat(40);
  const expected={tenant:"tenant",source:"source",generation:"generation",seal:"a".repeat(64),
    predecessor:"b".repeat(64),operationId:"12345678-1234-4abc-8def-123456789abc",
    requestDigest:"c".repeat(64),before:[[5,3,7],[2,2,2],[0,0,0]],families:[0,0,1,2]};
  const next=[[9,4,9],[2,2,3],[1,1,1]];
  const payload=JSON.stringify([1,expected.tenant,expected.source,expected.generation,expected.seal,
    expected.predecessor,expected.operationId,expected.requestDigest,expected.before,next,[[0,0],[0,1],[1,0],[2,1]]]);
  const sign=async(text)=>{
    const signed="jupiter-history-primary-receipt-v1\n"+text;
    return {receipt_payload:text,receipt_mac:createHmac("sha256",key).update(signed).digest("hex"),
      receipt_digest:Buffer.from(await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(signed))).toString("hex")};
  };
  const receipt=await sign(payload);
  assert.equal(receipt.receipt_mac,"14f0b2d4e75c853e9bc8a8b6f4f9097497ec6ec0c49787de62ded69191569bbb");
  assert.equal(receipt.receipt_digest,"7a961bf4fb049c65cdd587db19e050a27427cfa9601e36939d7330633493bde5");
  assert.deepEqual(JSON.parse(JSON.stringify(await history.verifyOraclePrimaryReceipt(key,receipt,expected))),
    {digest:receipt.receipt_digest,after:next,changes:[0,1,0,1]});
  for(const [field,value] of Object.entries({tenant:"other",source:"other",generation:"other",seal:"d".repeat(64),
    predecessor:"d".repeat(64),operationId:"22345678-1234-4abc-8def-123456789abc",requestDigest:"d".repeat(64),
    before:[[5,3,8],[2,2,2],[0,0,0]],families:[0,1,0,2]})){
    await assert.rejects(history.verifyOraclePrimaryReceipt(key,receipt,{...expected,[field]:value}),/unavailable/);
  }
  for(const alter of [p=>p[9][0][2]++,p=>p[10][0][1]=true,p=>p[10].reverse(),p=>p[10].pop(),p=>p.push(1),
    p=>p[8][0][2]=Number.MAX_SAFE_INTEGER,p=>p[9][0][0]=Number.MAX_SAFE_INTEGER+1]){
    const p=JSON.parse(payload);alter(p);
    await assert.rejects(history.verifyOraclePrimaryReceipt(key,await sign(JSON.stringify(p)),expected),/unavailable/);
  }
  for(const bad of [{...receipt,receipt_mac:"0".repeat(64)},{...receipt,receipt_digest:"0".repeat(64)},
    await sign(" "+payload),{...receipt,extra:1}]){
    await assert.rejects(history.verifyOraclePrimaryReceipt(key,bad,expected),/unavailable/);
  }
  const families=["router_ping","custom_ping","traffic"];
  function createFrontier(){
    const db=new DatabaseSync(":memory:");
    db.exec(history.ORACLE_PRIMARY_FRONTIER_SCHEMA);
    for(let i=0;i<3;i++)db.prepare("INSERT INTO jupiter_history_frontier VALUES(?,?,?,?,?,?,?,?)").run(
      families[i],expected.tenant,expected.source,expected.generation,...expected.before[i],expected.predecessor);
    return db;
  }
  const snapshot=db=>JSON.stringify(db.prepare("SELECT * FROM jupiter_history_frontier ORDER BY family").all());
  function adapter(db,opts={}){
    return {withSession(mode){assert.equal(mode,"first-primary");return {
      prepare(sql){return{bind(...args){return{sql,args};}};},
      async batch(statements){
        db.exec("BEGIN IMMEDIATE");
        try{
          const result=statements.map(({sql,args},index)=>{
            if(index===2&&opts.fail)throw Error("fixture rollback");
            const statement=db.prepare(sql);
            return index===1?{success:true,results:[],meta:{changes:statement.run(...args).changes}}:
              {success:true,results:statement.all(...args)};
          });
          db.exec("COMMIT");
          if(opts.lost)throw Error("lost response");
          return result;
        }catch(error){if(db.isTransaction)db.exec("ROLLBACK");throw error;}
      }
    };}};
  }
  const adopt=(db,opts={})=>history.adoptOraclePrimaryReceipt(adapter(db,opts),key,receipt,expected);
  let db=createFrontier(),before=snapshot(db);
  await adopt(db);
  const after=snapshot(db);
  assert.notEqual(before,after);
  assert.equal(JSON.parse(after).every(row=>row.receipt_sha256===receipt.receipt_digest),true);
  const written=db.prepare("SELECT total_changes() AS n").get().n;
  await adopt(db);
  assert.equal(db.prepare("SELECT total_changes() AS n").get().n,written);
  assert.equal(snapshot(db),after);
  db.close();
  for(const sql of ["DELETE FROM jupiter_history_frontier WHERE family='traffic'",
    "UPDATE jupiter_history_frontier SET tenant_id='wrong' WHERE family='traffic'",
    "UPDATE jupiter_history_frontier SET receipt_sha256='"+"d".repeat(64)+"' WHERE family='traffic'",
    "CREATE TRIGGER unwanted BEFORE UPDATE ON jupiter_history_frontier BEGIN SELECT RAISE(IGNORE); END",
    "CREATE INDEX unwanted ON jupiter_history_frontier(receipt_sha256)"]){
    db=createFrontier();db.exec(sql);before=snapshot(db);
    await assert.rejects(adopt(db),/unavailable/);
    assert.equal(snapshot(db),before);db.close();
  }
  db=createFrontier();before=snapshot(db);
  await assert.rejects(adopt(db,{fail:true}),/unavailable/);
  assert.equal(snapshot(db),before);
  await assert.rejects(adopt(db,{lost:true}),/unavailable/);
  assert.equal(snapshot(db),after);
  await adopt(db);assert.equal(snapshot(db),after);db.close();
  let calls=0;
  await assert.rejects(history.adoptOraclePrimaryReceipt({withSession(){calls++;throw Error("must not query");}},
    key,{...receipt,receipt_mac:"0".repeat(64)},expected),/unavailable/);
  assert.equal(calls,0);
  console.log("PASS primary receipt codec/shared vector and actual three-row CAS helper (isolated SQLite, no D1 activation)");
}

// Actual Worker reconciliation transport and primary anchor reader, with
// independently generated receiver-format MACs and isolated SQLite rows.
{
  const key=env.ORACLE_HISTORY_HMAC_KEY;
  const scope={tenant:"tenant",source:env.ORACLE_HISTORY_SOURCE_ID,generation:"generation",seal:"a".repeat(64)};
  const primaryEnv={...env,ORACLE_HISTORY_MODE:"disabled",ORACLE_HISTORY_PRIMARY_MODE:"sealed-v1"};
  const before=[[5,3,7],[2,2,2],[0,0,0]],next=[[8,4,8],[2,2,2],[0,0,0]],predecessor="b".repeat(64);
  const db=new DatabaseSync(":memory:");
  db.exec(history.ORACLE_PRIMARY_FRONTIER_SCHEMA);
  for(const [i,family] of ["router_ping","custom_ping","traffic"].entries())
    db.prepare("INSERT INTO jupiter_history_frontier VALUES(?,?,?,?,?,?,?,?)").run(
      family,scope.tenant,scope.source,scope.generation,...before[i],predecessor);
  const adapter={withSession(mode){assert.equal(mode,"first-primary");return {
    prepare(sql){const statement=db.prepare(sql);return{bind(...args){return{async all(){
      return{success:true,results:statement.all(...args)};
    }};}};}
  };}};
  const hash=async text=>Buffer.from(await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(text))).toString("hex");
  const sign=(domain,text)=>createHmac("sha256",key).update(domain+text).digest("hex");
  const receiptPayload=JSON.stringify([1,scope.tenant,scope.source,scope.generation,scope.seal,predecessor,
    "12345678-1234-4abc-8def-123456789abc","c".repeat(64),before,next,[[0,1]]]);
  const receiptDomain="jupiter-history-primary-receipt-v1\n",statusDomain="jupiter-history-primary-reconcile-v1\n";
  const receipt={receipt_payload:receiptPayload,receipt_mac:sign(receiptDomain,receiptPayload),
    receipt_digest:await hash(receiptDomain+receiptPayload)};
  let saved;
  async function reply(options,action,digest,vector,pending,alter=()=>{}){
    const body=JSON.parse(options.body),headers=options.headers;
    assert.equal(body.operation,"primary_reconcile");
    const raw=JSON.stringify([1,scope.tenant,scope.source,scope.generation,scope.seal,
      await hash(options.body),headers["X-Jupiter-History-Timestamp"],headers["X-Jupiter-History-Nonce"],
      action,digest,vector,pending?.receipt_digest??null]);
    const result={...body,success:true,status_payload:raw,status_mac:sign(statusDomain,raw),pending_receipt:pending};
    alter(result);return result;
  }
  const invoke=(ack=false,e=primaryEnv)=>history.reconcileOraclePrimaryFrontier(e,adapter,scope,ack);
  transport=async(_url,o)=>Response.json(await reply(o,"replay_pending",receipt.receipt_digest,next,receipt));
  const replay=await invoke(true);
  assert.equal(replay.action,"replay_pending");
  assert.deepEqual(JSON.parse(JSON.stringify(replay.pendingReceipt)),receipt);
  for(const alter of [
    r=>r.status_mac="0".repeat(64),
    r=>r.pending_receipt={...receipt,receipt_mac:"0".repeat(64)},
    r=>r.pending_receipt=null,
    r=>r.canonical_digest="d".repeat(64),
    r=>{const p=JSON.parse(r.status_payload);p[7]="different";r.status_payload=JSON.stringify(p);r.status_mac=sign(statusDomain,r.status_payload);},
    r=>{const p=JSON.parse(r.status_payload);p[10][0][2]++;r.status_payload=JSON.stringify(p);r.status_mac=sign(statusDomain,r.status_payload);}
  ]){
    transport=async(_url,o)=>Response.json(await reply(o,"replay_pending",receipt.receipt_digest,next,receipt,alter));
    await assert.rejects(invoke(),/unavailable/);
  }
  transport=async(_url,o)=>{saved=await reply(o,"ready",predecessor,before,null);return Response.json(saved);};
  assert.equal((await invoke()).action,"ready");
  transport=async(_url,o)=>Response.json({...saved,...JSON.parse(o.body)});
  await assert.rejects(invoke(),/unavailable/,"A signed status from a prior request cannot be replayed");
  const requestCount=requests;
  for(const e of [{...primaryEnv,ORACLE_HISTORY_PRIMARY_MODE:"disabled"},
    {...primaryEnv,ORACLE_HISTORY_MODE:"pinned-v1"},
    {...primaryEnv,ORACLE_HISTORY_PUBLISH_MODE:"verified-append-only-v1"}])
    await assert.rejects(invoke(false,e),/unavailable/);
  db.exec("UPDATE jupiter_history_frontier SET tenant_id='foreign' WHERE family='traffic'");
  await assert.rejects(invoke(),/unavailable/);
  assert.equal(requests,requestCount);
  db.exec("UPDATE jupiter_history_frontier SET tenant_id='tenant'");
  db.exec("CREATE INDEX unexpected ON jupiter_history_frontier(receipt_sha256)");
  await assert.rejects(invoke(),/unavailable/);
  assert.equal(requests,requestCount);
  db.exec("DROP INDEX unexpected");
  const change=db.prepare("UPDATE jupiter_history_frontier SET through_id=?,row_count=?,source_sequence=?,receipt_sha256=? WHERE family=?");
  for(const [i,family] of ["router_ping","custom_ping","traffic"].entries())change.run(...next[i],receipt.receipt_digest,family);
  transport=async(_url,o)=>Response.json(await reply(o,"acknowledge_pending",receipt.receipt_digest,next,receipt));
  assert.equal((await invoke()).action,"acknowledge_pending");
  await assert.rejects(invoke(true),/unavailable/);
  transport=async(_url,o)=>Response.json(await reply(o,"ready",receipt.receipt_digest,next,null));
  assert.equal((await invoke(true)).action,"ready");
  transport=async(_url,o)=>{const result=await reply(o,"ready",receipt.receipt_digest,next,null);
    db.exec("UPDATE jupiter_history_frontier SET receipt_sha256='"+predecessor+"'");return Response.json(result);};
  await assert.rejects(invoke(true),/unavailable/,"Canonical anchor changed during remote IO");
  db.close();
  console.log("PASS actual primary reconciliation transport: request-bound MAC, canonical scope/vector, pending receipt, replay and mode gates (isolated SQLite)");
}
