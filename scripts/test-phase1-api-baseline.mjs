import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";

// The owner accepted this already-live source before Phase 1 API work began.
// This complements the canonical 67-boundary guard; it never resets its hashes.
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const manifest=JSON.parse(readFileSync(resolve(root,"docs/mikrotik-pppoe-installer-freeze.json"),"utf8"));
const accepted=manifest.owner_confirmed_baseline;
const hash=value=>createHash("sha256").update(value).digest("hex");
assert.equal(accepted?.confirmed_live_commit,"2044cc42f499555cc7bee646e24a92b6d878ce38");
assert.equal(hash(JSON.stringify(accepted)),"49540ca35cd9bbe887df28c83b992395621326df577ad6f9dc575126b49b4209","The owner-confirmed acceptance record changed; Phase 1 does not authorize unlocking it.");
assert.equal(manifest.state,"frozen");
assert.equal(accepted.protected_boundary_count,67);
assert.deepEqual(manifest.protected.map(entry=>entry.id),accepted.protected_boundary_ids);
assert.equal(accepted.additional_frozen_files.length,14);
for(const entry of accepted.additional_frozen_files){
  const source=readFileSync(resolve(root,entry.path),"utf8").replace(/\r\n/g,"\n");
  assert.equal(hash(source),entry.sha256,`Owner-locked Phase 1 baseline changed: ${entry.path}`);
}
console.log("PASS Phase 1 owner-confirmed 2044cc4 baseline: 67 canonical boundaries retained and 14 additional timer/payment/release files unchanged.");
