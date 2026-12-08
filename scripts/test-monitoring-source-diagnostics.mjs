// Validate the read-only snapshot fallback and customer Monitoring diagnostics.
// Run: node scripts/test-monitoring-source-diagnostics.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
const ts=createRequire(import.meta.url)("typescript");

const telemetrySource = readFileSync(new URL("../app/lib/mikrotik-telemetry-source.ts", import.meta.url), "utf8");
const telemetryJs = ts.transpileModule(telemetrySource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const telemetryExports = {};
runInNewContext(telemetryJs, { exports: telemetryExports, URL, Error }, { timeout: 3000 });

const installer = readFileSync(new URL("../app/lib/mikrotik-router-agent-installer.ts", import.meta.url), "utf8");
const moduleJs = ts.transpileModule(installer, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const exports = {};
const loadTelemetry = (specifier) => {
  assert.equal(specifier, "./mikrotik-telemetry-source");
  return telemetryExports;
};
runInNewContext(moduleJs, { exports, require: loadTelemetry, URL, Error }, { timeout: 3000 });

const generated = exports.buildMikrotikRouterAgentInstaller(
  "josmt_" + "a".repeat(64), "https://erp.example.invalid", null, "both", undefined, 7);
assert.equal((generated.match(/source=\$newSource/g)||[]).length,2,"install and upgrade use the same program");
const declaration=generated.split(":local newSource (")[1].split(");\n  :local checkedProgram")[0];
const program=declaration.split(" . "+String.fromCharCode(92,10)+"    ")
  .map(line=>JSON.parse(line.replaceAll(String.fromCharCode(92)+"$","$"))).join("");
// Agent 1.24 serializes typed RouterOS dictionaries instead of concatenating
// literal JSON. Inspect the actual decoded program's degradation stages and
// completed-batch receipt gates; this is source verification, not a ROS emulator.
function verifySnapshotSafety(source) {
  const start=source.indexOf(':local basePoll '),end=source.indexOf(':if (($response->"success")!=true)',start);
  assert.ok(start>=0&&end>start,"locate the real session poll program");
  const poll=source.slice(start,end);
  const serialized=[...poll.matchAll(/:set pollBody \[:serialize to=json value=\$pollPayload options=json\.no-string-conversion\]/g)];
  assert.equal(serialized.length,4,"full, no-neighbor, sessions-only and deferred-heartbeat bodies all use native JSON serialization");
  const stages=serialized.map((match,index)=>poll.slice(index?serialized[index-1].index+serialized[index-1][0].length:0,match.index));
  assert.match(stages[0],/:if \(\$activeComplete=true\)/,"only a complete source read can publish an active snapshot");
  assert.match(stages[0],/:if \(\[:len \$activeRows\]<=200\)/,"large session lists use the bounded batch path");
  assert.ok(stages[0].includes(':set ($pollPayload->"olt_neighbors") $oltNeighbors'),"initial legacy poll retains optional neighbors");
  assert.ok(stages[0].includes(':set ($pollPayload->"profiles") $profileRows'),"initial poll retains optional profiles");
  for(const stage of stages.slice(0,3)) {
    assert.ok(stage.includes(':set ($pollPayload->"active_sessions_complete") true'),"each inline snapshot retains explicit completeness evidence");
    assert.ok(stage.includes(':set ($pollPayload->"active_sessions") $activeRows'),"no profiles-only inline fallback may suppress active PPPoE status");
  }
  for(const stage of stages.slice(1,3)) {
    assert.match(stage,/:if \(\[\$josByteLength \$pollBody\]>=48000\)/,"fallback decisions use the UTF-8 byte guard");
    assert.ok(stage.includes(':set pollPayload $basePoll'),"fallback starts with clean base metadata");
    assert.ok(!stage.includes('olt_neighbors'),"first degradation removes optional neighbor metadata");
  }
  assert.ok(stages[1].includes(':set ($pollPayload->"profiles") $profileRows'),"first fallback preserves profiles with complete sessions");
  assert.ok(!stages[2].includes('profiles'),"second fallback drops optional profiles before sessions");
  assert.ok(poll.includes(':if ([$josByteLength $pollBody]>=48000) do={ :set useSessionBatch true }'),"oversize complete sessions switch to batching rather than a partial inline list");
  assert.ok(poll.includes(':local sessionExpected {sessions=[:len $activeRows]}'),"batch expected count comes from the actual full session list");
  assert.ok(poll.includes(':set response [$josUploadBatch $api $headers $activeRows $sessionExpected "sessions" $josByteLength $pppoeSummary $profileRows]'),"batch path passes the typed count map through a RouterOS-valid function argument");
  assert.ok(poll.includes(':if (($activeComplete=false) || ($useSessionBatch=true))'),"incomplete or uncompleted batched reads enter the deferred heartbeat path");
  const heartbeatStart=stages[3].indexOf(':set pollPayload {');
  assert.ok(heartbeatStart>=0);
  const heartbeat=stages[3].slice(heartbeatStart);
  assert.match(heartbeat,/"defer_operations"=true/,"heartbeat-only fallback defers exact-session operations");
  assert.doesNotMatch(heartbeat,/active_sessions|profiles|olt_neighbors/,"heartbeat cannot assert an empty or incomplete session list");
  assert.ok(poll.includes(':if ([$josByteLength $pollBody]>=48000) do={ :log warning "JOS ERP pppoe_poll_request_limit"; :return "" }'),"oversize final requests are logged and never sent");
  assert.ok(poll.includes('pppoe_sessions_batch_unavailable'),"failed session batches remain explicit diagnostics");
  assert.match(stages[0],/"agent_version"="1\.24";"ipam_binding_version"=1;"pppoe_operations_version"=1/,"native JSON preserves typed protocol metadata and quoted underscore keys");
  assert.match(heartbeat,/"agent_version"="1\.24";"ipam_binding_version"=1;"pppoe_operations_version"=1/,"deferred heartbeat retains typed agent capabilities");
  assert.doesNotMatch(poll,/:set pollBody (?:\(|")/,"native serializer owns JSON escaping rather than hand-built embedded quotes");

  const batchStart=source.indexOf(':local josUploadBatch do={'),batchEnd=source.indexOf(':local profileRows ',batchStart);
  assert.ok(batchStart>=0&&batchEnd>batchStart);
  const batch=source.slice(batchStart,batchEnd);
  for(const expected of ['(($receipt->"phase")!="commit")','(($receipt->"generation")!=$generation)','(($receipt->"next_offset")!=$rowCount)','(($receipt->"complete")!=true)'])
    assert.ok(batch.includes(expected),"completed batch must verify receipt before the poll becomes successful: "+expected);
  assert.ok(batch.includes('pppoe_batch_commit_unverified'),"unverified commit receipt is rejected");
}
verifySnapshotSafety(program);
assert.throws(()=>verifySnapshotSafety(program.replaceAll(':set ($pollPayload->"active_sessions_complete") true',':set ($pollPayload->"active_sessions_complete") false')),/completeness evidence/);
assert.throws(()=>verifySnapshotSafety(program.replace('"defer_operations"=true','"defer_operations"=false')),/defers exact-session operations/);
assert.throws(()=>verifySnapshotSafety(program.replace(':local sessionExpected {sessions=[:len $activeRows]}',':local sessionExpected {sessions=0}')),/actual full session list/);
assert.throws(()=>verifySnapshotSafety(program.replace('$activeRows $sessionExpected "sessions"','$activeRows {sessions=[:len $activeRows]} "sessions"')),/RouterOS-valid function argument/);
assert.throws(()=>verifySnapshotSafety(program.replace('(($receipt->"complete")!=true)','(($receipt->"complete")!=false)')),/completed batch must verify receipt/);

const page = readFileSync(new URL("../app/routes/customers.$customerId.tsx", import.meta.url), "utf8");
for (const field of [
  "Monitoring Data Sources", "routerAgentLastSeen", "telemetryLastSeen",
  "accountingState", "lastUsageSample", "Router Agent Last Poll",
  "PPPoE Accounting Settings", "Latest PPPoE Usage Sample", "OLT Optical"
]) assert.ok(page.includes(field), "missing read-only Monitoring diagnostic: " + field);
assert.ok(page.includes("SELECT MAX(sampled_at) AS last_sample"),
  "usage freshness must be derived from actual recorded samples");
assert.ok(page.includes('freshCustomerObservation(monitoringSources.routerAgentLastSeen)'),
  "stale router agent must not appear as recently online");
assert.ok(page.includes("last_checked_at") && page.includes("Unknown — no fresh verified session observation"),
  "a router heartbeat must not be substituted for verified client status");
assert.ok(page.includes("No fresh") === false || page.includes("freshCustomerObservation"),
  "stale status remains explicit");

// Exercise the real router-monitoring handler with deterministic transport
// doubles. Router API/auth/timeout errors are not failed ICMP measurements.
const worker=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const monitorStart=worker.indexOf("async function handleNetworkMonitoring(");
const monitorEnd=worker.indexOf("function ingestHex(",monitorStart);
assert.ok(monitorStart>=0&&monitorEnd>monitorStart);
const adminHelper=worker.split("\n").find(line=>line.startsWith("function networkIsAdmin("));
assert.ok(adminHelper);
const monitorExports={};
const monitorCode=ts.transpileModule(adminHelper+"\n"+worker.slice(monitorStart,monitorEnd)+"\nexports.handle=handleNetworkMonitoring;",{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText;
const collectionExports={}, collectionModel={}, collectorPolicy={}, trafficRead={};
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/mikrotik-collection.ts",import.meta.url),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:collectionModel});
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/collector-policy.server.ts",import.meta.url),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:collectorPolicy,Response});
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/mikrotik-traffic-read.server.ts",import.meta.url),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:trafficRead});
const collectionSource=readFileSync(new URL("../app/lib/mikrotik-collection.server.ts",import.meta.url),"utf8");
runInNewContext(ts.transpileModule(collectionSource,{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,{exports:collectionExports,require:n=>{if(n==="./collector-policy.server")return collectorPolicy;if(n==="./mikrotik-traffic-read.server")return trafficRead;assert.equal(n,"./mikrotik-collection");return collectionModel;}});
let allFailed=false, collection=null, probes=0;
const devices=[1,2,3].map(id=>({id,name:"Fixture switch "+id,ip_address:"192.0.2."+id,type:"switch",device_type:"switch",branch_id:1,pop_id:1}));
const monitorDb={prepare(sql){return {bind(){return this},async all(){return {results:sql.includes("FROM erp_mikrotik_routers")
  ?[{collection,id:1,name:"Fixture router",host:"192.0.2.100",port:8729,username:"fixture",password_ciphertext:"fixture",timeout_seconds:5,branch_id:1,pop_id:1}]:devices};}};}};
runInNewContext(monitorCode,{
  exports:monitorExports,Response,Date,hardwareAccess:async()=>({head:true,grants:[]}),hardwareAllowed:()=>true,deviceRight:(kind,action)=>kind+"."+action,...collectionExports,
  hasPermission:()=>true,networkBranchPopAllowed:async()=>true,tenantForWorkspace:async()=>"owner_standalone",
  routerDefaultGateways:async()=>[],
  routerPing:async(_env,_routerId,target)=>{
    probes++;
    if(allFailed||target.endsWith(".3"))throw new Error("Fixture transport failure, not an ICMP reply");
    const online=target.endsWith(".1");
    return {online,latency_ms:online?1:null,packet_loss:online?0:100,sent:4,received:online?4:0,raw:"fixture"};
  }
});
const monitorArgs=[new Request("https://erp.example.invalid/api/network-monitoring"),{DB:monitorDb},{role:"admin",staffId:1,permissions:["*"]}];
const mixed=await (await monitorExports.handle(...monitorArgs)).json();
assert.equal(mixed.mode,"live");
assert.equal(mixed.targets[0].online,true);
assert.equal(mixed.targets[1].online,false,"An actual failed ICMP measurement remains offline");
assert.equal(mixed.targets[1].packet_loss,100);
assert.equal(mixed.targets[2].online,null,"Transport failure must not manufacture Offline");
assert.equal(mixed.targets[2].status,"unknown");
for(const key of ["packet_loss","latency_ms","sent","received"])assert.equal(mixed.targets[2][key],null,key+" must remain unmeasured");
assert.ok(!JSON.stringify(mixed).includes("Fixture transport failure"),"Do not leak raw transport errors");
allFailed=true;
const unavailable=await (await monitorExports.handle(...monitorArgs)).json();
assert.equal(unavailable.mode,"unavailable","No measured target must not display a LIVE badge");
assert.ok(unavailable.targets.every(target=>target.online===null));

collection=JSON.stringify(collectionExports.collectionPreset(false));
const before=probes;
assert.equal((await (await monitorExports.handle(...monitorArgs)).json()).mode,"paused");
assert.equal(probes,before,"Disabled router must not receive probes");

// Empty successful API responses also lack measurement evidence. Evaluate the
// real ping parser with a canonical read adapter double; no router or network is contacted.
const pingStart=worker.indexOf("async function routerPing(");
const pingEnd=worker.indexOf("async function routerDefaultGateways(",pingStart);
assert.ok(pingStart>=0&&pingEnd>pingStart);
const pingExports={};let pingRows=[];
runInNewContext(ts.transpileModule(worker.slice(pingStart,pingEnd)+"\nexports.ping=routerPing;",{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,{
  exports:pingExports,
  readRouterApi:async(_env,id,work)=>{assert.equal(id,7);return {value:await work(async path=>{assert.equal(path,"/ping?address=192.0.2.1&count=4");return pingRows})}}
});
await assert.rejects(pingExports.ping({},7,"192.0.2.1"),/no ping measurement/);
pingRows=[{sent:"4",received:"0","packet-loss":"100"}];
const offline=await pingExports.ping({},7,"192.0.2.1");
assert.equal(offline.online,false);assert.equal(offline.packet_loss,100);assert.equal(offline.sent,4);
pingRows=[{}];await assert.rejects(pingExports.ping({},7,"192.0.2.1"),/incomplete ping measurements/);
pingRows=[{sent:"4",received:"4","avg-rtt":"123us"}];assert.equal((await pingExports.ping({},7,"192.0.2.1")).latency_ms,0.123);
const networkPage=readFileSync(new URL("../app/components/NetworkWorkspace.tsx",import.meta.url),"utf8");
assert.ok(!networkPage.includes('p.online?'),"UI must distinguish false from an unavailable/null measurement");
assert.ok(networkPage.includes('p.online===false?t("OFFLINE"):t("UNKNOWN")'));
assert.ok(networkPage.includes('t("● PROBES UNAVAILABLE")'));
// Run the actual dashboard snapshot selector against isolated multi-router
// fixtures: telemetry registration IDs are NOT ERP router inventory IDs.
const start=networkPage.indexOf("export function isFreshRouterSample(");
const end=networkPage.indexOf("export default function NetworkWorkspace",start);
assert.ok(start>=0&&end>start);
const dashboardExports={};
runInNewContext(ts.transpileModule(networkPage.slice(start,end),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,{exports:dashboardExports,Date});
const pick=dashboardExports.selectedRouterSnapshot, stamp=Date.now(), at=ms=>new Date(stamp+ms).toISOString();
const dashboardData={
 erpRouters:[{id:1,name:"Fixture A"},{id:2,name:"Fixture B"}],
 routers:[{id:101,mikrotik_router_id:1,is_active:1},{id:1,mikrotik_router_id:2,is_active:1},{id:999,mikrotik_router_id:1,is_active:0}],
 telemetry:[{router_id:1,cpu_load:99,received_at:at(-1000)},{router_id:101,cpu_load:7,received_at:at(-5000)}],
 trafficSamples:[
  {router_id:1,interface_name:"aggregate",rx_bps:999,source_timestamp:at(-1000),received_at:at(-1000)},
  {router_id:999,interface_name:"aggregate",rx_bps:888,source_timestamp:at(-1000),received_at:at(-1000)},
  {router_id:101,interface_name:"aggregate",rx_bps:123,source_timestamp:at(-2000),received_at:at(-1000)}],
 devices:[{id:8,device_type:"olt",status:"active"},{id:9,device_type:"switch",status:"active"},{id:10,device_type:"olt",status:"archived"}],
 mappings:[{router_id:101,device_id:8},{router_id:101,device_id:8},{router_id:1,device_id:9},{router_id:101,device_id:10}]
};
// The existing active-only API returns no is_active on the inventory rows.
assert.equal(dashboardExports.activeInventoryRouters(dashboardData).length,2);
assert.equal(dashboardExports.activeInventoryRouters({erpRouters:[{id:1},{id:2,is_active:0}]}).length,1);
assert.ok(networkPage.includes("activeInventoryRouters(ingestData)"),"Dropdown uses the actual status endpoint projection");
const livePorts={router:{id:1},polled_at:at(-2000),interfaces:[{name:"sfp1",status:"up"}]};
let view=pick(dashboardData,"1",livePorts,false,false,stamp);
assert.equal(view.aggregate.rx_bps,123);assert.equal(view.telemetry.cpu_load,7);
assert.equal(view.olts,1);assert.equal(view.switches,0);assert.equal(view.ports.length,1);
view=pick(dashboardData,"2",livePorts,false,false,stamp);
assert.equal(view.aggregate.rx_bps,999);assert.equal(view.ports,null,"Previous router port response must not appear under new selection");
assert.equal(pick(dashboardData,"3",livePorts,false,false,stamp).aggregate,null);
assert.equal(pick(dashboardData,"1",livePorts,true,false,stamp).aggregate,null,"Failed ingest refresh cannot show previous aggregate as live");
assert.equal(pick(dashboardData,"1",livePorts,false,true,stamp).ports,null,"Failed interface refresh cannot show previous port state as live");
assert.equal(pick(dashboardData,"1",livePorts,false,false,stamp+181000).ports,null);
assert.equal(pick(dashboardData,"1",livePorts,false,false,stamp+181000).aggregate,null);
assert.equal(pick(dashboardData,"1",{...livePorts,polled_at:at(1000)},false,false,stamp).ports,null,"Future samples are not live");
assert.equal(pick(dashboardData,"1",{...livePorts,interfaces:[]},false,false,stamp).ports.length,0,"Measured empty response is distinct from no sample");
assert.ok(networkPage.includes('hidden={!shown("ports")}')&&networkPage.includes('hidden={!shown("telemetry")}'),"Dashboard sections remain individually configurable");
console.log("PASS selected router overview: namespace identity, permitted mapped counts, stale/future/failed samples and independent view options");
console.log("PASS safe PPPoE snapshot, source freshness and unknown RouterOS transport-error monitoring");
