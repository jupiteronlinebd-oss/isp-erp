// Regression coverage for saved ping target address normalization and metadata reporting.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const helperSource=readFileSync(new URL("../app/lib/network-ping-target-address.ts",import.meta.url),"utf8");
const helperJs=ts.transpileModule(helperSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const helperExports={};
runInNewContext(helperJs,{exports:helperExports,module:{exports:helperExports},URL},{timeout:1000});
const normalize=helperExports.normalizePingTargetAddress;
assert.equal(normalize(" EXAMPLE.COM "),"example.com");
assert.equal(normalize("198.51.100.42"),"198.51.100.42");
assert.equal(normalize("2001:0DB8:0000:0000:0000:0000:0000:0001"),"2001:db8::1");
assert.equal(normalize("::ffff:192.0.2.1"),"::ffff:c000:201");
for(const invalid of ["","https://example.com","not a host","example-.com","256.1.1.1","2001:db8:::1","2001:db8::1/64","fe80::1%ether1","[2001:db8::1]"]){
  assert.equal(normalize(invalid),null,`must reject ${invalid}`);
}

const route=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const page=readFileSync(new URL("../app/routes/network.packet-loss.tsx",import.meta.url),"utf8");
assert.ok(route.includes("import { normalizePingTargetAddress } from \"../app/lib/network-ping-target-address\""));
assert.ok(route.includes("const address=normalizePingTargetAddress(body?.address)"));
assert.ok(route.includes("Valid domain, IPv4, or IPv6 address"));
assert.ok(route.includes("wan_interfaces:Number(coverage?.wan_interfaces||0)"));
assert.ok(page.includes("const normalized=normalizePingTargetAddress(address);return normalized&&(normalized.includes(\":\")"));
assert.ok(page.includes("Domain, IPv4, or IPv6 address"));
assert.ok(page.includes("sample.wan_interface||\"Not recorded\""));
assert.ok(page.includes("p.wan_interface||\"Not Recorded\""));
assert.ok(page.includes("\"WAN interface\""));
console.log("Packet loss custom target IPv4/IPv6 and WAN metadata regressions passed");
