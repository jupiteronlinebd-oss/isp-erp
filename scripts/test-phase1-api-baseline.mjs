import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";

// Preserve the original owner-confirmed live baseline. The one separately
// approved payment accounting candidate is pinned here and in its explicit
// exception record; it is not a replacement lifetime acceptance record.
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const manifest=JSON.parse(readFileSync(resolve(root,"docs/mikrotik-pppoe-installer-freeze.json"),"utf8"));
const hash=value=>createHash("sha256").update(value).digest("hex");
const candidateId="payment-accounting-2026-12-08";
const candidate={
  path:"app/lib/payment-settlement.server.ts",
  previous_sha256:"e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
  sha256:"e6008ba35f9c55dbae025548f6e97a377d0a95adc048de0502228df30d4439a5",
  state:"approved_candidate_awaiting_live_acceptance",
};
function validate(record){
  const accepted=record.owner_confirmed_baseline;
  assert.equal(accepted?.confirmed_live_commit,"2044cc42f499555cc7bee646e24a92b6d878ce38");
  assert.equal(hash(JSON.stringify(accepted)),"49540ca35cd9bbe887df28c83b992395621326df577ad6f9dc575126b49b4209","The historical owner-confirmed acceptance record changed.");
  assert.equal(record.state,"frozen");
  assert.equal(accepted.protected_boundary_count,67);
  assert.deepEqual(record.protected.map(entry=>entry.id),accepted.protected_boundary_ids);
  assert.equal(accepted.additional_frozen_files.length,14);
  const exceptions=record.owner_unfreeze_records.filter(entry=>entry.phase1_candidate!==undefined||entry.record_id===candidateId);
  assert.equal(exceptions.length,1,"Exactly one approved Phase 1 payment candidate is required.");
  const exception=exceptions[0];
  assert.equal(exception.record_id,candidateId,"Unknown Phase 1 exception.");
  assert.equal(exception.owner_approval_date,"2026-12-08");
  assert.equal(exception.owner_approval_quote,"হ্যাঁ, এই সীমিত পরিবর্তনের অনুমতি দিলাম");
  assert.deepEqual(exception.phase1_candidate,candidate,"Unapproved candidate path, baseline or hash.");
  assert.deepEqual(exception.affected_boundaries,[candidate.path,"scripts/test-phase1-api-baseline.mjs"]);
  assert.equal(accepted.additional_frozen_files.find(entry=>entry.path===candidate.path)?.sha256,candidate.previous_sha256);
  return accepted;
}
function verify(record,read){
  for(const entry of validate(record).additional_frozen_files){
    const expected=entry.path===candidate.path?candidate.sha256:entry.sha256;
    assert.equal(hash(read(entry.path).replace(/\r\n/g,"\n")),expected,`Owner-locked Phase 1 source changed: ${entry.path}`);
  }
}
const read=path=>readFileSync(resolve(root,path),"utf8");
verify(manifest,read);
for(const change of [
  record=>{record.owner_unfreeze_records=record.owner_unfreeze_records.filter(entry=>entry.record_id!==candidateId);},
  record=>{record.owner_unfreeze_records.push(structuredClone(record.owner_unfreeze_records.find(entry=>entry.record_id===candidateId)));},
  record=>{record.owner_unfreeze_records.find(entry=>entry.record_id===candidateId).phase1_candidate.sha256="f".repeat(64);},
  record=>{record.owner_unfreeze_records.find(entry=>entry.record_id===candidateId).phase1_candidate.path="app/lib/payment-provider-verification.server.ts";},
  record=>{record.owner_confirmed_baseline.additional_frozen_files[0].sha256="f".repeat(64);},
]){
  const changed=structuredClone(manifest);change(changed);
  assert.throws(()=>verify(changed,read),assert.AssertionError);
}
for(const entry of manifest.owner_confirmed_baseline.additional_frozen_files)
  assert.throws(()=>verify(manifest,path=>read(path)+(path===entry.path?"\n// unapproved drift":"")),assert.AssertionError);
console.log("PASS Phase 1 historical owner baseline and all 67 boundaries retained; 13 additional files unchanged; one exact owner-approved payment candidate verified. Missing/duplicate/unknown candidates and all protected source drift rejected. Live acceptance remains pending.");
