import assert from "node:assert/strict";
import {validateInstallationManifest,compareProductReleaseVersions,reviewCloudflareReleaseTransition} from "./tenant-installation-preflight.mjs";
function runTests(validate, assert) {
  const a = {tenantId:"synthetic-a",workerName:"erp-a",domains:["erp.a.example.test"],databaseId:"11111111-1111-1111-1111-111111111111",cacheNamespaceId:"1".repeat(32),buckets:{CUSTOMER_DOCUMENTS:"a-documents",BRAND_ASSETS:"a-documents",BACKUPS:"a-backups",MOBILE_APP_DOWNLOADS:"a-mobile"},credentialScope:"a-secrets",whiteLabelAppId:"test.example.a"};
  const b = {tenantId:"synthetic-b",workerName:"erp-b",domains:["erp.b.example.test"],databaseId:"22222222-2222-2222-2222-222222222222",cacheNamespaceId:"2".repeat(32),buckets:{CUSTOMER_DOCUMENTS:"b-documents",BRAND_ASSETS:"b-brand",BACKUPS:"b-backups",MOBILE_APP_DOWNLOADS:"b-mobile"},credentialScope:"b-secrets",whiteLabelAppId:"test.example.b"};
  const make=()=>JSON.parse(JSON.stringify({schemaVersion:1,tenants:[a,b]}));
  let count=0;
  const good=manifest=>{assert(validate(manifest).ok,"valid synthetic assignments rejected");count++;};
  const bad=(edit,expected)=>{const m=make();edit(m);const result=validate(m);assert(!result.ok,"invalid manifest accepted");assert(result.errors.some(e=>e.includes(expected)),`missing rejection: ${expected}`);count++;};
  good(make());
  const universal=make();delete universal.tenants[1].whiteLabelAppId;good(universal);
  for(const [key,kind] of [["tenantId","tenant"],["workerName","worker"],["databaseId","D1"],["cacheNamespaceId","KV"],["credentialScope","credential scope"],["whiteLabelAppId","Android application ID"]]) {
    bad(m=>m.tenants[1][key]=m.tenants[0][key],`duplicate ${kind}`);
  }
  bad(m=>m.tenants[1].domains=[m.tenants[0].domains[0]],"duplicate hostname");
  bad(m=>m.tenants[1].domains.push(m.tenants[1].domains[0]),"duplicate hostname");
  for(const host of ["https://erp.a.example.test","ERP.A.EXAMPLE.TEST","*.example.test","192.0.2.1","erp.a.example.test:443","erp.a.example.test.","localhost","a..test","0x7f.0x0.0x0.0x1","a".repeat(64)+".example.test"]) bad(m=>m.tenants[1].domains=[host],"canonical lowercase DNS hostname");
  for(const key of Object.keys(a.buckets)) bad(m=>m.tenants[1].buckets[key]=m.tenants[0].buckets.CUSTOMER_DOCUMENTS,"duplicate R2 bucket");
  bad(m=>m.tenants[1].buckets.BACKUPS=m.tenants[1].buckets.CUSTOMER_DOCUMENTS,"duplicate R2 bucket");
  bad(m=>delete m.tenants[1].buckets.BACKUPS,"invalid bucket name");
  bad(m=>m.tenants[1].databaseId="","invalid identifier");
  bad(m=>m.tenants[1].cacheNamespaceId="","invalid identifier");
  bad(m=>m.tenants[1].paymentSecret="DO-NOT-LOG","unexpected field");
  bad(m=>m.schemaVersion=2,"unsupported version");
  bad(m=>m.tenants=[],"nonempty array");
  bad(m=>m.tenants[1]=null,"expected object");
  assert(!validate(null).ok,"null manifest accepted");count++;
  const malformed=make();malformed.tenants[1].paymentSecret="DO-NOT-LOG";
  assert(!JSON.stringify(validate(malformed)).includes("DO-NOT-LOG"),"unexpected field values leaked");count++;
  return count;
}
console.log(`Tenant installation preflight: ${runTests(validateInstallationManifest,assert.ok)} checks passed`);

function runReleaseTransitionTests(review,compare,assert){
  const A="11111111-1111-1111-1111-111111111111",B="22222222-2222-2222-2222-222222222222",C="33333333-3333-3333-3333-333333333333",binding="a".repeat(64);
  const release=(version,id,hash)=>({version,sourceSha:hash.repeat(40),artifactSha256:hash.repeat(64),workerVersionId:id,approved:true,signatureVerified:true,knownGood:true,securityBlocked:false,schemaMin:1,schemaMax:3});
  const active=release("v1.0.0",A,"a"),next={...release("v1.0.1",B,"b"),tenantId:"synthetic-a",workerName:"stage-erp-a",bindingFingerprint:binding};
  const fixture=()=>({intent:{operation:"update",channel:"stable",tenantId:"synthetic-a",workerName:"stage-erp-a",expectedDeploymentId:C,expectedArtifactSha256:next.artifactSha256,targetVersion:next.version,plannedSchemaVersion:2},observed:{tenantId:"synthetic-a",workerName:"stage-erp-a",deploymentId:C,bindingFingerprint:binding,schemaVersion:2,operationInProgress:false,release:{...active}},target:{...next},evidence:{bindingOwnershipVerified:true,backupVerified:true,healthChecksPassed:true,additiveMigrationVerified:true}});
  let count=0;
  const good=f=>{const p=review(f);assert(p.eligibleForReview&&p.deployAllowed===false,"valid transition rejected: "+p.errors.join(","));count++};
  const bad=(edit,reason,make=fixture)=>{const f=make();edit(f);const p=review(f);assert(!p.eligibleForReview&&p.deployAllowed===false&&p.errors.includes(reason),"missing rejection: "+reason);count++};
  good(fixture());
  const add=fixture();add.intent.plannedSchemaVersion=3;good(add);
  const rollback=()=>{const f=fixture();f.intent.operation="rollback";f.observed.release={...next};f.target={...active,tenantId:"synthetic-a",workerName:"stage-erp-a",bindingFingerprint:binding};f.intent.targetVersion=active.version;f.intent.expectedArtifactSha256=active.artifactSha256;return f};
  good(rollback());
  bad(f=>f.intent.plannedSchemaVersion=1,"rollback-must-not-revert-data-schema",rollback);
  bad(f=>f.target.securityBlocked=true,"target-not-approved-verified-safe",rollback);
  bad(f=>f.target.knownGood=false,"rollback-target-not-previous-known-good",rollback);
  for(const [a,b,w] of [["v1.0.0-beta.2","v1.0.0-beta.10",-1],["v1.0.0-beta.10","v1.0.0",-1],["v1.1.0","v1.0.99",1],["v2.0.0","v1.99.99",1],["v1.0.0","v1.0.0",0],["v01.0.0","v1.0.0",null],["v1.0.0-beta.0","v1.0.0",null],["v1.0.0-rc.1","v1.0.0",null],["v999999999999999999.0.0","v1.0.0",null]]){assert(compare(a,b)===w,"version comparison incorrect");count++}
  bad(f=>f.target.tenantId="synthetic-b","tenant-worker-mismatch");
  bad(f=>f.target.workerName="stage-erp-b","tenant-worker-mismatch");
  bad(f=>f.observed.deploymentId=B,"stale-deployment");
  bad(f=>f.observed.operationInProgress=true,"operation-in-progress-or-unknown");
  bad(f=>delete f.observed.operationInProgress,"operation-in-progress-or-unknown");
  bad(f=>f.target.sourceSha="invalid","invalid-release-identity");
  bad(f=>f.target.artifactSha256="c".repeat(64),"target-identity-mismatch");
  bad(f=>f.target.bindingFingerprint="c".repeat(64),"binding-mismatch");
  bad(f=>f.target.approved=false,"target-not-approved-verified-safe");
  bad(f=>f.target.signatureVerified=false,"target-not-approved-verified-safe");
  bad(f=>delete f.target.securityBlocked,"target-not-approved-verified-safe");
  bad(f=>f.evidence.backupVerified=false,"missing-preflight-evidence");
  bad(f=>f.evidence.healthChecksPassed=false,"missing-preflight-evidence");
  bad(f=>f.evidence.bindingOwnershipVerified=false,"missing-preflight-evidence");
  bad(f=>{f.target.version="v1.1.0-beta.1";f.intent.targetVersion=f.target.version},"prerelease-on-stable-channel");
  bad(f=>f.intent.plannedSchemaVersion=1,"schema-regression-or-invalid");
  bad(f=>f.target.schemaMin=3,"schema-incompatible");
  bad(f=>{f.intent.plannedSchemaVersion=3;f.observed.release.schemaMax=2},"no-safe-current-code-fallback");
  bad(f=>f.observed.release.securityBlocked=true,"no-safe-current-code-fallback");
  bad(f=>{f.intent.plannedSchemaVersion=3;f.evidence.additiveMigrationVerified=false},"migration-not-verified-additive");
  bad(f=>{f.target.version="v1.0.0";f.intent.targetVersion=f.target.version},"update-not-newer");
  assert(!review().eligibleForReview&&!review(null).eligibleForReview,"missing evidence accepted");count++;
  return count;
}
console.log(`Central release transition preflight: ${runReleaseTransitionTests(reviewCloudflareReleaseTransition,compareProductReleaseVersions,assert.ok)} checks passed`);
