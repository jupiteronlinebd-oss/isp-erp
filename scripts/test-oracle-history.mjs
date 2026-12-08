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
let sourceHistoryReads=0;
const db={prepare(sql){const q=sqlite.prepare(sql);let params=[];return {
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
let currentBranch=1, packetSession={...principal,permissions:["network.mikrotik.view"]}, legacyReads=0;
const packetD1={prepare(sql){const q=packetDb.prepare(sql);let params=[];return{
  bind(...values){params=values;return this;},async all(){return{success:true,results:q.all(...params)};},async first(){return q.get(...params)||null;}
};}};
const packetExports={};
runInNewContext(handlerCode,{exports:packetExports,module:{exports:packetExports},Request,Response,URL,Date,console,
  networkIsAdmin:s=>s.role==="admin"||s.role==="super_admin",hasPermission:(s,p)=>s.permissions.includes(p),
  tenantForWorkspace:async()=>"owner_standalone",hardwareAccess:async()=>({head:false,branch:currentBranch}),
  hardwareAllowed:(access,_permission,branch)=>branch===access.branch,
  getStaffSession:async()=>packetSession,oracleHistoryEnabled:history.oracleHistoryEnabled,readOraclePacketLoss:history.readOraclePacketLoss,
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
packetDb.close();
console.log("PASS actual packet-loss Worker handler: router/inventory scope, fresh session/RBAC, isolated data and default D1 path");
