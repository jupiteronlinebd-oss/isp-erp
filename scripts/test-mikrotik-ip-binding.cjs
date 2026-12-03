const assert=require("node:assert/strict"),{readFileSync}=require("node:fs"),ts=require("typescript");
require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(readFileSync(file,"utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {validIpBinding,assertRouterIpBinding}=require("../app/lib/mikrotik-ip-binding.ts");
const enabled=cidrs=>({enabled:true,cidrs});
for(const host of ["router.dynamic.example","10.0.0.8","100.64.1.2","203.0.113.18","2001:db8::1"]){
  assert.doesNotThrow(()=>assertRouterIpBinding(undefined,host));
  assert.doesNotThrow(()=>assertRouterIpBinding({enabled:false,cidrs:["192.0.2.1"]},host));
}
for(const invalid of [null,{},true,{enabled:true,cidrs:[]},{enabled:1,cidrs:["192.0.2.1"]},
  {enabled:false,cidrs:["999.0.0.1"]},{enabled:false,cidrs:[],foreign:1},enabled(Array(33).fill("192.0.2.1")),
  ...["192.0.2.1/33","192.0.2.1/-1","192.0.2.01","192.0.2.1/024","::/129","::ffff:192.0.2.1/95",
    "2001::db8::1","2001:db8:1:2:3:4:5:6:7","fe80::1%eth0","2001:db8::/64/x","https://router.example"].map(v=>enabled([v]))]){
  assert.equal(validIpBinding(invalid),false);
  assert.throws(()=>assertRouterIpBinding(invalid,"192.0.2.1"),/Invalid optional/);
}
for(const [cidrs,accepted,rejected] of [
  [["192.0.2.0/24"],["192.0.2.0","192.0.2.255","::ffff:192.0.2.18","::ffff:c000:212"],["192.0.1.255","192.0.3.0","2001:db8::1"]],
  [["192.0.2.17"],["192.0.2.17","::ffff:192.0.2.17"],["192.0.2.16","192.0.2.18"]],
  [["2001:db8:abcd:1200::/56"],["2001:db8:abcd:1200::","[2001:db8:abcd:12ff:ffff:ffff:ffff:ffff]"],["2001:db8:abcd:11ff:ffff:ffff:ffff:ffff","2001:db8:abcd:1300::"]],
  [["::ffff:192.0.2.0/120"],["192.0.2.18","::ffff:c000:2ff"],["192.0.3.0","::192.0.2.18"]],
  [["::/0"],["2001:db8::1","::1"],["192.0.2.1","::ffff:192.0.2.1"]],
]){
  assert.equal(validIpBinding(enabled(cidrs)),true);
  for(const host of accepted)assert.doesNotThrow(()=>assertRouterIpBinding(enabled(cidrs),host));
  for(const host of rejected)assert.throws(()=>assertRouterIpBinding(enabled(cidrs),host),/outside its optional/);
}
assert.throws(()=>assertRouterIpBinding(enabled(["192.0.2.17"]),"router.dynamic.example"),/literal static IP/);
console.log("PASS optional IP binding: absent/off open, strict opt-in CIDRs, IPv4/IPv6 boundaries, mapped-address normalization and explicit dynamic-host diagnostic");
