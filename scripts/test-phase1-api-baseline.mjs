import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";

// Preserve the original owner-confirmed live baseline and the first approved
// accounting candidate. The separately approved renewal-result correction is
// the current exact candidate, not a replacement lifetime acceptance record.
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const manifest=JSON.parse(readFileSync(resolve(root,"docs/mikrotik-pppoe-installer-freeze.json"),"utf8"));
const hash=value=>createHash("sha256").update(value).digest("hex");
const accountingCandidateId="payment-accounting-2026-12-08";
const accountingCandidate={
  path:"app/lib/payment-settlement.server.ts",
  previous_sha256:"e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
  sha256:"e6008ba35f9c55dbae025548f6e97a377d0a95adc048de0502228df30d4439a5",
  state:"approved_candidate_awaiting_live_acceptance",
};
const candidateId="payment-renewal-result-2026-12-08";
const candidate={
  path:accountingCandidate.path,
  previous_sha256:accountingCandidate.sha256,
  sha256:"1074ed9c0d1ae0ee6a30a6b5b0bf8bb0cb45389ac4d99c86f2145f9b4863581c",
  state:"approved_candidate_awaiting_live_acceptance",
};
const approved=[
  {id:accountingCandidateId,quote:"হ্যাঁ, এই সীমিত পরিবর্তনের অনুমতি দিলাম",candidate:accountingCandidate},
  {id:candidateId,quote:"হ্যাঁ, এই সীমিত সংশোধন করো",candidate},
];
// Independent pin for the separately approved test-loader exception and the
// changed freeze guard itself. No historical descriptor or baseline is reset.
const loaderCandidateId="protected-test-loaders-2026-12-08";
const loaderRecordDigest="e16ff2ae2458dcbd79b7a501c66ca1aea0cd5bdf063cb8cc179ccd58f484e082";
const loaderCandidates=[
  {id:"typed-operation-regressions",path:"scripts/test-mikrotik-agent-operations.mjs",previous_sha256:"5b78e6b1c54cf7084eaeda079487688a7423e57249bea6ac552c01b63182aa7b",sha256:"90840305b82c760d7b7c173eb66216bcb732da074590ef14a2c49f5ba1235728",state:"approved_candidate_awaiting_live_acceptance"},
  {id:"agent-schema-compat-regressions",path:"scripts/test-router-agent-schema-compat.mjs",previous_sha256:"d6608f6c9db2918413183652d49e38e0d22e4c342afb35043a54495d3af557c2",sha256:"1672fe20e957b4e50e3d9b64662107659f6d4cbf7371c2c9852f157c0abce4ad",state:"approved_candidate_awaiting_live_acceptance"},
  {id:"freeze-guard",path:"scripts/test-mikrotik-pppoe-freeze.mjs",previous_sha256:"d83a7ae152e3bd1816acc062c4e299103b668caec8fcf06cd96d745c12bcfa6b",state:"approved_candidate_awaiting_live_acceptance",sha256:"1fd5f97591a59d508be400fdc268fe9750bcadddb94630af7534222f5b58c272"},
];
function validateLoaderRecord(record){
  assert.equal(record.owner_unfreeze_records.length,14,"Only the exact preceding approvals and loader exception are authorized.");
  assert.equal(hash(JSON.stringify(record.owner_unfreeze_records.slice(0,-1))),"133945592045e0b6bf9d3ecd81a84b4808151f9626cec7c1829785320216fd2d","A historical approval record changed.");
  assert.equal(hash(JSON.stringify(record.protected)),"3ce8ae38b03fe128c5dbdc7b93785901224b3547ea8105f178547806f91d893a","Original protected descriptors or hashes changed.");
  const exception=record.owner_unfreeze_records.at(-1);
  assert.equal(exception.record_id,loaderCandidateId);
  assert.equal(exception.owner_approval_quote,"হ্যাঁ, শুধু এই সীমিত test ও integrity-record সংশোধনের অনুমতি দিলাম");
  assert.equal(hash(JSON.stringify(exception)),loaderRecordDigest,"The exact approved loader record changed.");
  assert.deepEqual(exception.protected_candidates,loaderCandidates,"Unapproved loader test or freeze guard candidate.");
  return loaderCandidates;
}
function validate(record){
  const accepted=record.owner_confirmed_baseline;
  assert.equal(accepted?.confirmed_live_commit,"2044cc42f499555cc7bee646e24a92b6d878ce38");
  assert.equal(hash(JSON.stringify(accepted)),"49540ca35cd9bbe887df28c83b992395621326df577ad6f9dc575126b49b4209","The historical owner-confirmed acceptance record changed.");
  assert.equal(record.state,"frozen");
  assert.equal(accepted.protected_boundary_count,67);
  assert.deepEqual(record.protected.map(entry=>entry.id),accepted.protected_boundary_ids);
  assert.equal(accepted.additional_frozen_files.length,14);
  const exceptions=record.owner_unfreeze_records.filter(entry=>entry.phase1_candidate!==undefined||approved.some(item=>item.id===entry.record_id));
  assert.deepEqual(exceptions.map(entry=>entry.record_id),approved.map(item=>item.id),"Exactly the two individually approved candidates are required in their original order.");
  assert.equal(hash(JSON.stringify(exceptions[0])),"21944b83fdaf84e6ef3478df22ca6c3eb1aebc473a0c1d9774905cfa0790f9c9","The earlier accounting approval record changed.");
  for(const [index,item] of approved.entries()){
    const exception=exceptions[index];
    assert.equal(exception.owner_approval_date,"2026-12-08");
    assert.equal(exception.owner_approval_quote,item.quote);
    assert.deepEqual(exception.phase1_candidate,item.candidate,"Unapproved candidate path, baseline or hash.");
    assert.deepEqual(exception.affected_boundaries,[candidate.path,"scripts/test-phase1-api-baseline.mjs"]);
  }
  assert.equal(accepted.additional_frozen_files.find(entry=>entry.path===candidate.path)?.sha256,accountingCandidate.previous_sha256);
  return accepted;
}
function verify(record,read){
  for(const entry of validate(record).additional_frozen_files){
    const expected=entry.path===candidate.path?candidate.sha256:entry.sha256;
    assert.equal(hash(read(entry.path).replace(/\r\n/g,"\n")),expected,`Owner-locked Phase 1 source changed: ${entry.path}`);
  }
  for(const entry of validateLoaderRecord(record))
    assert.equal(hash(read(entry.path).replace(/\r\n/g,"\n")),entry.sha256,`Approved loader or freeze guard candidate changed: ${entry.path}`);
}
const read=path=>readFileSync(resolve(root,path),"utf8");
verify(manifest,read);
for(const change of [
  ...approved.flatMap(({id})=>[
    record=>{record.owner_unfreeze_records=record.owner_unfreeze_records.filter(entry=>entry.record_id!==id);},
    record=>{record.owner_unfreeze_records.push(structuredClone(record.owner_unfreeze_records.find(entry=>entry.record_id===id)));},
    record=>{record.owner_unfreeze_records.find(entry=>entry.record_id===id).phase1_candidate.sha256="f".repeat(64);},
    record=>{record.owner_unfreeze_records.find(entry=>entry.record_id===id).phase1_candidate.path="app/lib/payment-provider-verification.server.ts";},
  ]),
  record=>{record.owner_confirmed_baseline.additional_frozen_files[0].sha256="f".repeat(64);},
  record=>{record.owner_unfreeze_records.pop();},
  record=>{record.owner_unfreeze_records.push(structuredClone(record.owner_unfreeze_records.at(-1)));},
  record=>{record.owner_unfreeze_records.push({...record.owner_unfreeze_records.at(-1),record_id:"unapproved-extra"});},
  record=>{record.owner_unfreeze_records.at(-1).record_id="unknown-candidate";},
  record=>{record.owner_unfreeze_records.at(-1).owner_approval_quote="unapproved";},
  record=>{record.owner_unfreeze_records[0].reason+=" changed";},
  record=>{record.protected[0].sha256="f".repeat(64);},
  ...[0,1,2].flatMap(index=>[
    record=>{record.owner_unfreeze_records.at(-1).protected_candidates.splice(index,1);},
    record=>{record.owner_unfreeze_records.at(-1).protected_candidates.push(structuredClone(record.owner_unfreeze_records.at(-1).protected_candidates[index]));},
    record=>{record.owner_unfreeze_records.at(-1).protected_candidates[index].sha256="f".repeat(64);},
    record=>{record.owner_unfreeze_records.at(-1).protected_candidates[index].previous_sha256="f".repeat(64);},
    record=>{record.owner_unfreeze_records.at(-1).protected_candidates[index].path="app/unapproved.ts";},
    record=>{record.owner_unfreeze_records.at(-1).protected_candidates[index].state="accepted";},
  ]),
]){
  const changed=structuredClone(manifest);change(changed);
  assert.throws(()=>verify(changed,read),assert.AssertionError);
}
for(const entry of [...manifest.owner_confirmed_baseline.additional_frozen_files,...loaderCandidates])
  assert.throws(()=>verify(manifest,path=>read(path)+(path===entry.path?"\n// unapproved drift":"")),assert.AssertionError);
console.log("PASS Phase 1 historical owner baseline and all 67 original boundaries retained; 13 additional files unchanged; both payment approvals preserved; exact loader tests, freeze guard and complete new record independently pinned. Missing/duplicate/unknown/extra candidates and all protected source drift rejected. Live acceptance remains pending.");
