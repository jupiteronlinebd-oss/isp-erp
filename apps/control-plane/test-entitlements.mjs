import assert from "node:assert/strict";
import {evaluateModuleAccess,evaluateCapacity,readRegisteredModuleAccess,summarizeConfiguredModules,readPendingRegistryConfiguration,pendingActivationReadiness} from "./entitlements.mjs";
function testPolicies(access,capacity,assert) {
 const t="test-a",m="billing",now=1000;
 const record={tenantId:t,moduleKey:m,state:"active",term:"monthly",startsAtMs:0,expiresAtMs:2000,enabled:1};
 let n=0;
 const check=(v,msg)=>{assert(v,msg);n++};
 check(access(t,m,record,now).allowed,"active license");
 for(const patch of [{tenantId:"test-b"},{moduleKey:"payments"},{state:"pending"},{state:"suspended"},{enabled:0},{enabled:true},{term:"unknown"},{expiresAtMs:null},{expiresAtMs:1000},{startsAtMs:1001},{startsAtMs:-1},{expiresAtMs:"2000"},{term:"lifetime"}]) check(!access(t,m,{...record,...patch},now).allowed,"fail closed");
 check(!access(t,m,null,now).allowed,"missing grant");
 check(!access(t,m,record,NaN).allowed,"invalid clock");
 check(access(t,m,{...record,term:"lifetime",expiresAtMs:null},now).allowed,"lifetime");
 check(access(t,m,{...record,startsAtMs:now},now).allowed,"inclusive start");
 const l={tenantId:t,resourceKey:"clients",maxCount:10};
 check(capacity(t,"clients",l,9),"last slot");
 check(!capacity(t,"clients",l,10),"limit");
 check(!capacity(t,"clients",l,9,2),"batch limit");
 check(capacity(t,"clients",{...l,maxCount:null},99999),"unlimited");
 for(const x of [null,{...l,tenantId:"test-b"},{...l,resourceKey:"staff"},{...l,maxCount:-1},{...l,maxCount:"10"},{...l,maxCount:0}]) check(!capacity(t,"clients",x,0),"missing or invalid limit");
 check(!capacity(t,"clients",l,-1),"invalid usage");
 check(!capacity(t,"clients",l,0,0),"invalid increment");
 check(!capacity(t,"clients",{...l,maxCount:null},Number.MAX_SAFE_INTEGER),"overflow");
 return n;
}
console.log(`Entitlements: ${testPolicies(evaluateModuleAccess,evaluateCapacity,assert.ok)} checks passed`);


const fixtureTime=1000;
const fixtureIdentity={tenantId:"test-a",workerName:"stage-test-a",hostname:"stage-test-a.example.test"};
let row={tenantId:"test-a",moduleKey:"billing",state:"active",term:"monthly",startsAtMs:0,expiresAtMs:2000,enabled:1},queries=0,unavailable=false;
const fixtureDb={prepare(sql){assert.ok(sql.includes("a.tenant_id=t.tenant_id")&&sql.includes("d.verified_at_ms<=?")&&sql.includes("g.tenant_id=t.tenant_id")&&sql.includes("WHERE t.tenant_id=?"));return {bind(...values){assert.deepEqual(values,["stage-test-a","stage-test-a.example.test",fixtureTime,"billing","test-a"]);return {async first(){queries++;if(unavailable)throw Error("unavailable");return row}}}}}};
assert.equal((await readRegisteredModuleAccess(fixtureDb,fixtureIdentity,"billing",fixtureTime)).allowed,true);
for(const patch of [{tenantId:"test-b"},{state:"pending"},{state:"suspended"},{expiresAtMs:fixtureTime},{enabled:0},{moduleKey:"hrm"}]){
 row={tenantId:"test-a",moduleKey:"billing",state:"active",term:"monthly",startsAtMs:0,expiresAtMs:2000,enabled:1,...patch};
 assert.equal((await readRegisteredModuleAccess(fixtureDb,fixtureIdentity,"billing",fixtureTime)).allowed,false);
}
row=null;assert.equal((await readRegisteredModuleAccess(fixtureDb,fixtureIdentity,"billing",fixtureTime)).reason,"installation_unverified");
unavailable=true;assert.equal((await readRegisteredModuleAccess(fixtureDb,fixtureIdentity,"billing",fixtureTime)).reason,"registry_unavailable");
const previousQueries=queries;
assert.equal((await readRegisteredModuleAccess(fixtureDb,{...fixtureIdentity,hostname:"https://bad"},"billing",fixtureTime)).reason,"invalid_context");
assert.equal((await readRegisteredModuleAccess(fixtureDb,fixtureIdentity,"../billing",fixtureTime)).reason,"invalid_context");
assert.equal(queries,previousQueries);
const config={tenant:{tenant_id:"test-a",state:"pending"},keys:["billing","hrm"],grants:{billing:1,hrm:0},license:{term:"monthly",starts_at_ms:0,expires_at_ms:2000}};
assert.deepEqual(summarizeConfiguredModules(config,fixtureTime),{configured:1,eligible:0,total:2});
assert.deepEqual(summarizeConfiguredModules({...config,tenant:{...config.tenant,state:"active"}},fixtureTime),{configured:1,eligible:1,total:2});
assert.deepEqual(summarizeConfiguredModules({...config,keys:["billing","billing"]},fixtureTime),{configured:0,eligible:0,total:0});
console.log("PASS registry-bound entitlement decisions and configured/effective summary");

const rowFixture={tenant_id:"test-a",display_name:"Fixture",state:"pending",catalog_json:'["billing"]',grants_json:'{"billing":1}',limits_json:'{"clients":10,"staff":null,"routers":1,"olts":0,"switches":1}',license_json:'{"term":"monthly","starts_at_ms":0,"expires_at_ms":2000}',revision:1,snapshot_json:'{"revision":0,"term":"monthly","starts":0,"expires":2000,"grants":{"billing":1},"limits":{"clients":10,"staff":null,"routers":1,"olts":0,"switches":1}}',domains:0,verified_domains:0,resource_counts_json:'{"worker":1,"d1":1,"kv":1,"r2":4}'};
let snapshotReads=0;
const snapshotDb={prepare(sql){assert.ok(sql.startsWith("SELECT t.tenant_id")&&sql.includes("r.revision=(SELECT MAX(revision)")&&sql.includes("t.state='pending'"));return {bind(id){assert.equal(id,"test-a");return {async first(){snapshotReads++;return rowFixture}}}}}};
const snapshot=await readPendingRegistryConfiguration(snapshotDb,"test-a");
assert.equal(snapshotReads,1);assert.equal(snapshot.registry.consistent,true);
assert.deepEqual(pendingActivationReadiness(snapshot,1000).map(x=>x.ok),[true,true,true,false,true,false]);
assert.deepEqual(pendingActivationReadiness(snapshot,2000).map(x=>x.ok),[true,false,true,false,true,false]);
rowFixture.grants_json='{"billing":0}';
assert.equal((await readPendingRegistryConfiguration(snapshotDb,"test-a")).registry.consistent,false);
assert.equal(await readPendingRegistryConfiguration(snapshotDb,"../invalid"),null);
console.log("PASS consistent pending registry snapshots and explicit activation blockers");
