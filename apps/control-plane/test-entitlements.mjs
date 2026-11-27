import assert from "node:assert/strict";
import {evaluateModuleAccess,evaluateCapacity,readRegisteredModuleAccess,summarizeConfiguredModules} from "./entitlements.mjs";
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
