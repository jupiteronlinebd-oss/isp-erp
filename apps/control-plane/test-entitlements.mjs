import assert from "node:assert/strict";
import {evaluateModuleAccess,evaluateCapacity} from "./entitlements.mjs";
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
