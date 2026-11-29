import assert from "node:assert/strict";
import { planFrozenRouterNames, resolveFrozenRouterSlug } from "../app/lib/mikrotik-v7-frozen-naming.server.ts";

assert.equal(resolveFrozenRouterSlug({customPrefix:"Custom-1",brandShortName:"SpeedNet"}),"custom-1");
assert.equal(resolveFrozenRouterSlug({brandShortName:"SpeedNet",organizationName:"Jupiter Online Services"}),"speednet");
assert.equal(resolveFrozenRouterSlug({brandShortName:"বাংলা",organizationName:"Jupiter Online Services"}),"jupiter");
assert.equal(resolveFrozenRouterSlug({organizationName:"বাংলা নেটওয়ার্ক"}),"isp");
assert.equal(resolveFrozenRouterSlug({organizationName:"বাংলা SpeedNet"}),"speednet");
for (const customPrefix of ["a--b","a-","-b","123abc","Bad Name"," a","a\n", "a".repeat(33),'a"','a;','a$','Kabc']) {
  assert.throws(() => resolveFrozenRouterSlug({customPrefix}), /INVALID_ROUTER_SCRIPT_PREFIX/);
}
const input={
  routerOsMajor:7,mode:"agent",identityVerified:true,branding:{organizationName:"SpeedNet"},
  inventory:{verifiedComplete:true,existingErpInstallation:false,scripts:[],schedulers:[]}
};
const names={pppoeSync:"speednet-erp-pppoe-sync",monitorReadonly:"speednet-erp-monitor-readonly"};
assert.deepEqual(planFrozenRouterNames(input),{state:"REVIEW_ONLY",installable:false,names});
assert.deepEqual(planFrozenRouterNames({...input,mode:"hybrid"}),{state:"REVIEW_ONLY",installable:false,names});
assert.equal(planFrozenRouterNames({...input,routerOsMajor:6}).state,"UNSUPPORTED_MODE");
for (const mode of ["direct-api","api-ssl","snmp"]) assert.equal(planFrozenRouterNames({...input,mode}).state,"UNSUPPORTED_MODE");
assert.equal(planFrozenRouterNames({...input,identityVerified:false,pinnedSlug:"speednet"}).state,"IDENTITY_UNVERIFIED");
assert.equal(planFrozenRouterNames({...input,pinnedSlug:"speed--net"}).state,"IDENTITY_UNVERIFIED");
assert.deepEqual(planFrozenRouterNames({...input,pinnedSlug:"speednet",branding:{customPrefix:'invalid$'}}),{state:"PRESERVE_EXISTING",installable:false,names});
assert.equal(planFrozenRouterNames({...input,inventory:null}).state,"INVENTORY_UNVERIFIED");
assert.equal(planFrozenRouterNames({...input,inventory:{...input.inventory,verifiedComplete:false}}).state,"INVENTORY_UNVERIFIED");
assert.equal(planFrozenRouterNames({...input,inventory:{...input.inventory,existingErpInstallation:true}}).state,"PRESERVE_EXISTING");
assert.equal(planFrozenRouterNames({...input,inventory:{...input.inventory,schedulers:[names.pppoeSync.toUpperCase()]}}).state,"NAME_COLLISION");
assert.equal(planFrozenRouterNames({...input,inventory:{...input.inventory,scripts:[names.monitorReadonly]}}).state,"NAME_COLLISION");
console.log("Frozen RouterOS v7 naming tests passed (no installation output)");
