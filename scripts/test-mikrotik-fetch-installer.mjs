// Execute the real download endpoint and generators with isolated repository
// boundaries. Device authentication and credential-vault implementations have
// separate SQLite suites; this suite verifies installer composition and routing.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

function load(path,imports={}){
 const exports={};
 const built=ts.transpileModule(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(built.diagnostics.length,0,path);
 runInNewContext(built.outputText,{exports,Response,Request,URL,crypto:webcrypto,require:id=>{assert.ok(Object.hasOwn(imports,id),"Unexpected import "+id);return imports[id];}},{filename:path,timeout:5000});
 return exports;
}
const wrapper=load("app/lib/mikrotik-fetch-installer.ts");
const telemetry=load("app/lib/mikrotik-telemetry-source.ts");
const canonical=load("app/lib/mikrotik-router-agent-installer.ts",{"./mikrotik-telemetry-source":telemetry});
const legacy=load("app/lib/mikrotik-pppoe-agent-template.ts");
const token="josmt_"+"a".repeat(64),pendingToken="josmt_"+"c".repeat(64),foreignPendingToken="josmt_"+"d".repeat(64),monitor="b".repeat(64),origin="https://fixture.invalid";
const command=wrapper.buildMikrotikFetchInstaller(5,token,origin);
assert.ok(!/[\r\n]/.test(command));
assert.ok(command.startsWith("{")&&command.endsWith("}"));
assert.ok(command.includes('/api/mikrotik/install/5?part=both&snmp=1'));
assert.ok(command.includes('http-header-field="Authorization: Bearer '+token+'"'));
assert.ok(!command.includes("?token=")&&!command.includes("&token="));
for(const part of ["check-certificate=yes","http-max-redirect-count=0","output=file","dst-path=$f","/import file-name=$f","/file remove $f","on-error={"])assert.ok(command.includes(part),part);
assert.equal((command.match(/\/file remove \$f/g)||[]).length,2,"Clean downloaded credentials on success and failure");
assert.notEqual(command,wrapper.buildMikrotikFetchInstaller(5,token,origin),"A fresh command has a unique temporary filename");
assert.ok(!wrapper.buildMikrotikFetchInstaller(20,monitor,origin,"legacy").includes("snmp=1"));
for(const id of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>wrapper.buildMikrotikFetchInstaller(id,token,origin));
for(const t of [monitor,"josmt_"+"z".repeat(64),"",token+'"; /system reboot'])assert.throws(()=>wrapper.buildMikrotikFetchInstaller(5,t,origin));
for(const o of ["http://fixture.invalid","https://user:pass@fixture.invalid","https://fixture.invalid/path","https://fixture.invalid/?token=x","https://fixture.invalid/#x"])assert.throws(()=>wrapper.buildMikrotikFetchInstaller(5,token,o));

const sql=new DatabaseSync(":memory:");
sql.exec("CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);CREATE TABLE mikrotik_router_enrollment(tenant_id TEXT,router_id INTEGER);CREATE TABLE network_ingest_routers(id INTEGER,mikrotik_router_id INTEGER,is_active INTEGER);INSERT INTO mikrotik_managed_routers VALUES(5,'fixture-tenant');INSERT INTO network_ingest_routers VALUES(20,5,1);");
const query=(text,args=[])=>({bind(...next){return query(text,next)},async first(){return sql.prepare(text).get(...args)??null},async all(){return {results:sql.prepare(text).all(...args)}}});
let paired={agent:token,monitor,telemetryId:20},enabled=true,outbound=true,authId=5,active=true,snmpCalls=0;
let snmpPlan={configured:true,preflight:':local josSnmpFixture "preflight"',source:':put "SNMP fixture apply"'};
const endpoint=load("app/lib/mikrotik-installer.server.ts",{
 "./installation-identity.server":{installationTenant:async()=>"fixture-tenant"},
 "./enterprise-controls.server":{featureEnabled:async()=>enabled},
 "./pppoe-agent.server":{authenticatePppoeAgentRequest:async(request,env,id)=>active&&id===20&&request.headers.get("Authorization")==="Bearer "+monitor?{linked_inventory_router_id:5,webhook_name:"fixture"}:null},
 "../../workers/lib/mikrotik-agent":{authenticateMikrotikAgentRequest:async request=>{
  if(!active)return null;
  const credential=request.headers.get("Authorization");
  if(credential==="Bearer "+token||credential==="Bearer "+pendingToken)return {routerId:authId};
  return credential==="Bearer "+foreignPendingToken?{routerId:6}:null;
 }},
 "./mikrotik-pppoe-agent-template":legacy,
 "./mikrotik-router-agent-installer":{buildMikrotikRouterAgentInstaller:(...args)=>{
  assert.equal(args[5],5,"The production download binds the authenticated inventory ID, not the linked telemetry ID");
  assert.equal(args[2],20,"The separately linked telemetry registration stays in its own argument");
  return canonical.buildMikrotikRouterAgentInstaller(...args);
 }},
 "./mikrotik-router-records.server":{readRouterEnrollment:async(env,tenant,id)=>{assert.equal(tenant,"fixture-tenant");assert.equal(id,5);return paired}},
 "./mikrotik-workspace.server":{workspacePolicy:async(db,tenant,id)=>{assert.equal(tenant,"fixture-tenant");assert.equal(id,5);return {policy:{routes:[{key:"outbound_agent",enabled:outbound}]}}}},
 "./mikrotik-snmp-installer.server":{routerSnmpInstall:async(env,id)=>{snmpCalls++;assert.equal(id,5);return snmpPlan}},
});
async function download({id=5,search="",authorization="Bearer "+token,method="GET",requestOrigin=origin,envOrigin}={}){
 const request=new Request(requestOrigin+"/api/mikrotik/install/"+id+search,{method,headers:authorization?{Authorization:authorization}:{}});
 const result=await endpoint.handleMikrotikInstaller(request,{DB:{prepare:query},...(envOrigin?{ERP_INSTALL_ORIGIN:envOrigin}:{})},id);
 assert.equal(result.headers.get("Cache-Control"),"private, no-store, max-age=0");
 assert.equal(result.headers.get("Pragma"),"no-cache");
 assert.equal(result.headers.get("Referrer-Policy"),"no-referrer");
 return {status:result.status,headers:result.headers,body:await result.text()};
}
const installed=await download();
assert.equal(installed.status,200);
assert.match(installed.headers.get("Content-Type"),/^text\/plain/);
assert.match(installed.headers.get("Content-Disposition"),/attachment; filename="jupiter-setup-5.rsc"/);
assert.ok(installed.body.length>65536,"Full source uses file download, avoiding RouterOS output=user limit");
assert.ok(installed.body.startsWith("{\n"));
assert.ok(installed.body.indexOf('josSnmpFixture')<installed.body.indexOf('/system script add'),"SNMP preflight precedes agent mutations");
assert.ok(installed.body.indexOf('SNMP fixture apply')>installed.body.indexOf('/system script add'));
assert.ok(installed.body.includes(monitor)&&installed.body.includes(token),"Independent monitor and control credentials survive composition");
assert.equal(snmpCalls,1);
const withoutSnmp=await download({search:"?part=both&snmp=0"});assert.equal(withoutSnmp.status,200);assert.equal(snmpCalls,1);
for(const search of ["?part=monitor&snmp=0","?part=pppoe&snmp=0"])assert.equal((await download({search})).status,200);
const pendingInstall=await download({authorization:"Bearer "+pendingToken,search:"?part=both&snmp=0"});
assert.equal(pendingInstall.status,200,"A same-router staged credential can download its own installer without promotion");
assert.ok(pendingInstall.body.includes(pendingToken)&&pendingInstall.body.includes(monitor));
assert.ok(!pendingInstall.body.includes(token),"A later response must not reuse a previous credential-bearing source");
assert.ok(pendingInstall.body.includes("/api/mikrotik/install/5?part=pppoe&snmp=0"),"Existing control ownership is proved against the inventory ID");
assert.ok(!pendingInstall.body.includes("/api/mikrotik/install/20?"),"Telemetry identity cannot replace control inventory identity");
for(const authorization of ["Bearer "+token,"Bearer "+pendingToken]){
 for(const id of [6,20])assert.equal((await download({id,authorization,search:"?part=pppoe&snmp=0"})).status,401,"Current and staged credentials are rejected on a different inventory path");
}
for(const search of ["?part=both&snmp=0","?part=pppoe&snmp=0","?part=monitor&snmp=0"]){
 const denied=await download({authorization:"Bearer "+foreignPendingToken,search});
 assert.equal(denied.status,401,"A different router's staged token cannot fetch this router's scripts");
 assert.ok(![token,pendingToken,foreignPendingToken,monitor].some(value=>denied.body.includes(value)));
}
const currentAgain=await download({search:"?part=both&snmp=0"});
assert.equal(currentAgain.body,withoutSnmp.body,"Changing Authorization cannot poison another uncached installer response");
const compatibility=await download({id:20,search:"?part=legacy&snmp=0",authorization:"Bearer "+monitor});
assert.equal(compatibility.status,200);assert.ok(compatibility.body.includes('/api/mikrotik/pppoe-agents/'));
assert.ok(compatibility.body.includes(origin)&&!compatibility.body.includes("erp.jupiterbd.net"));
for(const search of ["?part=other","?snmp=true","?token="+token,"?part=both&secret=x","?router_id=6"])assert.equal((await download({search})).status,400);
assert.equal((await download({method:"POST"})).status,405);
assert.equal((await download({id:0})).status,400);
assert.equal((await download({requestOrigin:"http://fixture.invalid"})).status,400);
assert.equal((await download({envOrigin:"https://other.invalid"})).status,403);
assert.equal((await download({authorization:null})).status,401);
assert.equal((await download({authorization:"Bearer "+monitor})).status,401);
assert.equal((await download({id:20,search:"?part=legacy",authorization:"Bearer "+token})).status,401);
active=false;assert.equal((await download()).status,401);active=true;
authId=6;assert.equal((await download()).status,401);authId=5;
enabled=false;assert.equal((await download()).status,404);enabled=true;
outbound=false;assert.equal((await download()).status,403);outbound=true;
sql.exec("UPDATE mikrotik_managed_routers SET tenant_id='other-tenant'");
for(const authorization of ["Bearer "+token,"Bearer "+pendingToken]){
 const denied=await download({authorization});assert.equal(denied.status,403);
 assert.ok(![token,pendingToken,monitor].some(value=>denied.body.includes(value)),"Foreign-tenant rejection contains no installer source or credentials");
}
sql.exec("UPDATE mikrotik_managed_routers SET tenant_id='fixture-tenant'");
sql.exec("UPDATE network_ingest_routers SET is_active=0");assert.equal((await download()).status,409);sql.exec("UPDATE network_ingest_routers SET is_active=1");
paired={agent:token,monitor,telemetryId:21};
sql.exec("INSERT INTO network_ingest_routers VALUES(21,6,1)");
assert.equal((await download()).status,409,"An enrollment cannot point at another inventory router's telemetry registration");
sql.exec("DELETE FROM network_ingest_routers WHERE id=21");
paired=null;sql.exec("INSERT INTO network_ingest_routers VALUES(21,5,1)");assert.equal((await download()).status,409);sql.exec("DELETE FROM network_ingest_routers WHERE id=21");
assert.equal((await download()).status,200,"Existing canonical single-registration credentials remain compatible");
sql.exec("INSERT INTO mikrotik_router_enrollment VALUES('fixture-tenant',5)");
assert.equal((await download()).status,409,"A stale independent enrollment must not silently replace the monitor credential");
assert.equal((await download({search:"?part=monitor&snmp=0"})).status,409);
assert.equal((await download({search:"?part=pppoe&snmp=0"})).status,200,"Control-only install does not replace the independent monitoring credential");
sql.exec("DELETE FROM mikrotik_router_enrollment");
snmpPlan={configured:false,reason:"Save the allowed collector source CIDRs."};
const missingProfile=await download();assert.equal(missingProfile.status,409);assert.ok(missingProfile.body.includes("collector source CIDRs"));assert.ok(!missingProfile.body.includes(token)&&!missingProfile.body.includes(monitor));
assert.equal((await download({search:"?part=pppoe&snmp=0"})).status,200);
assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM mikrotik_managed_routers").get().n,1);
assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM network_ingest_routers").get().n,1);
sql.close();
console.log("One-line installer and download endpoint: exact inventory/telemetry binding, current/staged/cross-router auth, tenant isolation, dual credentials, preflight, uncached source and failure checks passed (RouterOS execution unverified)");
