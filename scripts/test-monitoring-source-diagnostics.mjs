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
  "josmt_" + "a".repeat(64), "https://erp.jupiterbd.net");
assert.equal((generated.match(/source=\$newSource/g)||[]).length,2,"install and upgrade use the same program");
const declaration=generated.split(":local newSource (")[1].split(");\n  :local checkedProgram")[0];
const program=declaration.split(" . "+String.fromCharCode(92,10)+"    ")
  .map(line=>JSON.parse(line.replaceAll(String.fromCharCode(92)+"$","$"))).join("");
// Inventory can extend an otherwise complete poll. Only literal replacement
// bodies below are the three snapshot fallback levels.
const fallback=program.split(/\r?\n/).filter(line=>/:set pollBody (?:\(|")/.test(line));
assert.equal(fallback.length,3,"the shared program retains all three snapshot fallbacks");
assert.ok(fallback[0].includes('"profiles"') === false, "RouterOS should have escaped JSON keys, not nested bare quotes");
assert.ok(fallback[0].includes('profiles') && fallback[0].includes('active_sessions'),
  "first fallback must drop OLT neighbor metadata while retaining active PPPoE snapshot");
assert.ok(fallback[1].includes("active_sessions") && !fallback[1].includes("profiles"),
  "second fallback must keep active sessions before optional profiles");
assert.ok(!fallback[2].includes("active_sessions") && !fallback[2].includes("profiles"),
  "final heartbeat-only fallback must not send incomplete active session lists");
assert.ok(fallback[0].includes("active_sessions_complete")&&fallback[1].includes("active_sessions_complete"),
  "Full active-list fallback levels retain explicit completeness evidence");
assert.ok(!fallback[2].includes("active_sessions_complete"),
  "Heartbeat-only fallback cannot prove session absence or authorize a reused-ID kick");
assert.ok(generated.includes("active session list exceeds safe request size"),
  "oversize snapshot must be explicitly logged on RouterOS");
assert.ok(!fallback.some(x => x.includes("profiles") && !x.includes("active_sessions")),
  "no profiles-only fallback may silently suppress live PPPoE status");
const escapedKey = String.fromCharCode(92) + '"agent_version' + String.fromCharCode(92) + '"';
assert.ok(fallback.every(x => x.includes(escapedKey)), "each RouterOS fallback must escape embedded JSON quotes");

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
const collectionExports={}, collectionModel={}, collectorPolicy={};
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/mikrotik-collection.ts",import.meta.url),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:collectionModel});
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/collector-policy.server.ts",import.meta.url),"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:collectorPolicy,Response});
const collectionSource=readFileSync(new URL("../app/lib/mikrotik-collection.server.ts",import.meta.url),"utf8");
runInNewContext(ts.transpileModule(collectionSource,{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,{exports:collectionExports,require:n=>{if(n==="./collector-policy.server")return collectorPolicy;assert.equal(n,"./mikrotik-collection");return collectionModel;}});
let allFailed=false, collection=null, probes=0;
const devices=[1,2,3].map(id=>({id,name:"Fixture switch "+id,ip_address:"192.0.2."+id,type:"switch",device_type:"switch",branch_id:1,pop_id:1}));
const monitorDb={prepare(sql){return {async all(){return {results:sql.includes("FROM erp_mikrotik_routers")
  ?[{collection,id:1,name:"Fixture router",host:"192.0.2.100",port:8729,username:"fixture",password_ciphertext:"fixture",timeout_seconds:5,branch_id:1,pop_id:1}]:devices};}};}};
runInNewContext(monitorCode,{
  exports:monitorExports,Response,Date,hardwareAccess:async()=>({head:true,grants:[]}),hardwareAllowed:()=>true,deviceRight:(kind,action)=>kind+"."+action,...collectionExports,
  hasPermission:()=>true,networkBranchPopAllowed:async()=>true,decryptRouterPassword:async()=>"fixture-only",
  routerDefaultGateways:async()=>[],
  routerPing:async(_host,_port,_user,_password,_timeout,target)=>{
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
// real ping parser with a local socket double; no router or network is contacted.
const pingStart=worker.indexOf("async function routerPing(");
const pingEnd=worker.indexOf("async function routerDefaultGateways(",pingStart);
assert.ok(pingStart>=0&&pingEnd>pingStart);
const pingExports={};let pingRows=[];
runInNewContext(ts.transpileModule(worker.slice(pingStart,pingEnd)+"\nexports.ping=routerPing;",{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,{
  exports:pingExports,setTimeout,clearTimeout,
  connect:()=>({readable:{getReader:()=>({})},writable:{getWriter:()=>({})},close(){}}),
  RouterSentenceReader:class {},routerCommand:async(_writer,_reader,words)=>words[0]==="/ping"?pingRows:[]
});
await assert.rejects(pingExports.ping("192.0.2.100",8729,"fixture","fixture",5,"192.0.2.1"),/no ping measurement/);
pingRows=[{sent:"4",received:"0","packet-loss":"100"}];
const offline=await pingExports.ping("192.0.2.100",8729,"fixture","fixture",5,"192.0.2.1");
assert.equal(offline.online,false);assert.equal(offline.packet_loss,100);assert.equal(offline.sent,4);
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
