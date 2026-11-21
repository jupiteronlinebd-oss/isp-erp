// Regression coverage for legacy customer audit value rendering; no DB or production access.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const source=readFileSync(new URL("../app/routes/customers.$customerId.tsx",import.meta.url),"utf8");
const match=source.match(/^const auditValue=.*;$/m);
assert.ok(match,"Customer audit scalar normalization helper must exist");
const js=ts.transpileModule(match[0]+"\nauditValue;",{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const auditValue=runInNewContext(js);
const cases=[
 [{from:"active",to:"inactive"},"from","active"],
 [{from:"active",to:"inactive"},"to","inactive"],
 ["active","from",undefined],
 ["active","to","active"],
 [42,"to",42],
 [false,"to",false],
 [null,"to",null],
 [undefined,"to",undefined],
 [{from:{secret:"nested"},to:["nested"]},"from",undefined],
 [{from:{secret:"nested"},to:["nested"]},"to",undefined],
 [[1,2],"to",undefined],
 [{to:"ok"},"from",undefined],
 [{to:"ok"},"to","ok"],
];
for(const [input,side,expected] of cases){
 assert.equal(auditValue(input,side),expected,`auditValue(${JSON.stringify(input)},${side})`);
}
assert.ok(source.includes('profileStatus(auditValue(v,"from"),t)'),"Status history must normalize from values");
assert.ok(source.includes('profileStatus(auditValue(v,"to"),t)'),"Status history must normalize to values");
assert.ok(source.includes('auditValue(v,"from")??"—"'),"Change log must normalize from values");
assert.ok(source.includes('auditValue(v,"to")??"—"'),"Change log must normalize to values");
assert.ok(source.includes('hasPermission(staff,"customers.nid.view")'),"NID reveal requires the dedicated permission");
assert.ok(source.includes("customer_nid_staff_access_logs"),"NID reveal must write its staff access audit");
assert.ok(source.includes("canViewNid=false"),"NID reveal fails closed when its audit write fails");
assert.ok(source.includes("customer.nid_number=canViewNid?decrypted:maskNid(decrypted)"),"Denied NID reads remain masked");
console.log("Customer audit legacy scalar regression checks passed");
