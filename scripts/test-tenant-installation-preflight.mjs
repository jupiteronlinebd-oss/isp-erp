import assert from "node:assert/strict";
import {validateInstallationManifest,compareProductReleaseVersions,reviewCloudflareReleaseTransition,verifySignedReleaseCatalog,reviewSignedCloudflareReleaseTransition} from "./tenant-installation-preflight.mjs";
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
  bad(m=>m.schemaVersion=3,"unsupported version");
  bad(m=>m.schemaVersion=2,"unsupported provider");
  bad(m=>m.tenants=[],"nonempty array");
  bad(m=>m.tenants[1]=null,"expected object");
  assert(!validate(null).ok,"null manifest accepted");count++;
  const malformed=make();malformed.tenants[1].paymentSecret="DO-NOT-LOG";
  assert(!JSON.stringify(validate(malformed)).includes("DO-NOT-LOG"),"unexpected field values leaked");count++;
  return count;
}
console.log(`Tenant installation preflight: ${runTests(validateInstallationManifest,assert.ok)} checks passed`);

function runPortableManifestTests(validate,assert){
  const uuid=n=>String(n).padStart(8,"0")+"-1111-4111-8111-111111111111";
  const local=(n,arch="arm64")=>({provider:"self_hosted",installationId:uuid(n),tenantId:"local-"+n,credentialScope:"local-scope-"+n,whiteLabelAppId:"test.local.node"+n,hostId:uuid(n+100),os:"ubuntu",architecture:arch,endpoint:{scheme:"https",host:"192.168.1.10",port:8443},storage:{sqliteId:uuid(n+200),kvId:uuid(n+300),objects:{CUSTOMER_DOCUMENTS:uuid(n+400),BRAND_ASSETS:uuid(n+500),BACKUPS:uuid(n+600),MOBILE_APP_DOWNLOADS:uuid(n+700)}}});
  const cloud={provider:"cloudflare",installationId:uuid(3),tenantId:"cloud-a",workerName:"erp-a",domains:["erp.a.example.test"],databaseId:uuid(4),cacheNamespaceId:"1".repeat(32),buckets:{CUSTOMER_DOCUMENTS:"a-documents",BRAND_ASSETS:"a-documents",BACKUPS:"a-backups",MOBILE_APP_DOWNLOADS:"a-mobile"},credentialScope:"cloud-scope",whiteLabelAppId:"test.cloud.a"};
  const make=()=>JSON.parse(JSON.stringify({schemaVersion:2,tenants:[local(1),local(2,"amd64"),cloud]}));
  let count=0;
  const good=m=>{const r=validate(m);assert(r.ok&&r.deployAllowed===false,"portable declaration rejected: "+r.errors.join(", "));count++;};
  const bad=(edit,expected)=>{const m=make();edit(m);const r=validate(m);assert(!r.ok&&r.deployAllowed===false&&r.errors.some(e=>e.includes(expected)),"missing portable rejection: "+expected+" "+r.errors.join(", "));count++;};
  good(make());
  const one=make();one.tenants=one.tenants.slice(0,1);good(one);
  const cf=make();cf.tenants=cf.tenants.slice(2);good(cf);
  const dns=make();dns.tenants[0].endpoint.host="erp.local.example.test";dns.tenants[0].endpoint.port=443;good(dns);
  for(const [key,kind] of [["installationId","installation"],["hostId","host"],["tenantId","tenant"],["credentialScope","credential scope"],["whiteLabelAppId","Android application ID"]])bad(m=>m.tenants[1][key]=m.tenants[0][key],"duplicate "+kind);
  for(const key of ["installationId","tenantId","credentialScope","whiteLabelAppId"])bad(m=>m.tenants[2][key]=m.tenants[0][key],"duplicate");
  bad(m=>m.tenants[0].endpoint.host=m.tenants[2].domains[0],"duplicate hostname");
  bad(m=>{m.tenants[0].endpoint.host="203.0.113.5";m.tenants[1].endpoint.host="203.0.113.5"},"duplicate public endpoint");
  const forwarded=make();forwarded.tenants[0].endpoint.host="203.0.113.5";forwarded.tenants[1].endpoint.host="203.0.113.5";forwarded.tenants[1].endpoint.port=8444;good(forwarded);
  const numericLabel=make();numericLabel.tenants[0].endpoint.host="node.0x7f.example.test";good(numericLabel);
  for(const host of ["0x7f.0x0.0x0.0x1","127.0.0.0x1","erp.example.0x1","erp.example.0x","xn--.example.test","erp.xn--a.test"])bad(m=>m.tenants[0].endpoint.host=host,"canonical DNS or IPv4");
  bad(m=>m.tenants[1].storage.kvId=m.tenants[0].storage.sqliteId,"duplicate local storage");
  bad(m=>m.tenants[1].storage.objects.BACKUPS=m.tenants[1].storage.objects.CUSTOMER_DOCUMENTS,"duplicate local storage");
  bad(m=>m.tenants[0].storage.sqliteId="/var/lib/erp/database.sqlite","invalid identifier");
  bad(m=>m.tenants[0].storage.objects.BACKUPS="00000000-0000-0000-0000-000000000000","invalid identifier");
  bad(m=>delete m.tenants[0].storage.objects.BACKUPS,"invalid identifier");
  bad(m=>m.tenants[0].databaseId=uuid(900),"unexpected field");
  bad(m=>m.tenants[2].storage=m.tenants[0].storage,"unexpected field");
  bad(m=>m.tenants[2].cacheNamespaceId="not-valid","invalid identifier");
  bad(m=>m.tenants[0].architecture="armv7","unsupported architecture");
  bad(m=>m.tenants[0].os="windows","unsupported operating system");
  bad(m=>m.tenants[0].endpoint.scheme="http","trusted TLS required");
  for(const port of [0,65536,1.5,"443"])bad(m=>m.tenants[0].endpoint.port=port,"invalid port");
  for(const host of ["http://192.168.1.1","192.168.001.1","0.0.0.0","224.0.0.1","erp.example.test:443","ERP.example.test","*.example.test","localhost","erp.example.test\n"])bad(m=>m.tenants[0].endpoint.host=host,"canonical DNS or IPv4");
  bad(m=>m.tenants[0].provider="collector","unsupported provider");
  bad(m=>m.tenants[0].credentialScope="private\n","invalid identifier");
  bad(m=>m.tenants[0].storage.secret="DO-NOT-LOG","unexpected field");
  const sensitive=make();sensitive.tenants[0].storage.secret="DO-NOT-LOG";assert(!JSON.stringify(validate(sensitive)).includes("DO-NOT-LOG"),"secret leaked");count++;
  return count;
}
console.log("Portable installation declaration checks passed:",runPortableManifestTests(validateInstallationManifest,assert.ok));

function runReleaseTransitionTests(review,compare,assert){
  const A="11111111-1111-1111-1111-111111111111",B="22222222-2222-2222-2222-222222222222",C="33333333-3333-3333-3333-333333333333",binding="a".repeat(64);
  const release=(version,id,hash)=>({version,sourceSha:hash.repeat(40),artifactSha256:hash.repeat(64),workerVersionId:id,approved:true,signatureVerified:true,knownGood:true,securityBlocked:false,schemaMin:1,schemaMax:3});
  const active=release("v1.0.0",A,"a"),next={...release("v1.0.1",B,"b"),tenantId:"synthetic-a",workerName:"stage-erp-a",bindingFingerprint:binding};
  const fixture=()=>({intent:{operation:"update",channel:"stable",tenantId:"synthetic-a",workerName:"stage-erp-a",expectedDeploymentId:C,expectedArtifactSha256:next.artifactSha256,targetVersion:next.version,plannedSchemaVersion:2},observed:{tenantId:"synthetic-a",workerName:"stage-erp-a",deploymentId:C,bindingFingerprint:binding,schemaVersion:2,operationInProgress:false,release:{...active}},target:{...next},evidence:{bindingOwnershipVerified:true,backupVerified:true,targetHealthChecksPassed:true,recoveryControllerHealthy:true,activeHealthChecksPassed:true,additiveMigrationVerified:true}});
  let count=0;
  const good=f=>{const p=review(f);assert(p.eligibleForReview&&p.deployAllowed===false,"valid transition rejected: "+p.errors.join(","));count++};
  const bad=(edit,reason,make=fixture)=>{const f=make();edit(f);const p=review(f);assert(!p.eligibleForReview&&p.deployAllowed===false&&p.errors.includes(reason),"missing rejection: "+reason);count++};
  good(fixture());
  const add=fixture();add.intent.plannedSchemaVersion=3;good(add);
  const rollback=()=>{const f=fixture();f.intent.operation="rollback";f.observed.release={...next};f.target={...active,tenantId:"synthetic-a",workerName:"stage-erp-a",bindingFingerprint:binding};f.intent.targetVersion=active.version;f.intent.expectedArtifactSha256=active.artifactSha256;return f};
  good(rollback());
  const brokenActive=rollback();brokenActive.evidence.activeHealthChecksPassed=false;good(brokenActive);
  bad(f=>f.evidence.activeHealthChecksPassed=false,"active-health-not-verified-for-update");
  bad(f=>f.evidence.recoveryControllerHealthy=false,"missing-preflight-evidence",rollback);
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
  bad(f=>f.evidence.targetHealthChecksPassed=false,"missing-preflight-evidence");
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

async function runSignedCatalogTests(verify,assert){
  const key=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  const other=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  const now=1795737600,previous={sequence:0,digest:null};
  const make=()=>({product:"jupiterbd-erp",schemaVersion:1,sequence:1,issuedAt:now-10,expiresAt:now+3600,releases:[{version:"v1.0.0",sourceSha:"a".repeat(40),artifactSha256:"b".repeat(64),schemaMin:1,schemaMax:2,securityBlocked:false}]});
  const sign=async(raw)=>{const payload=new TextEncoder().encode(raw);const signature=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key.privateKey,payload));return {payload,signature,publicKey:key.publicKey,now,previous}};
  let count=0;const good=async(f)=>{const p=await verify(f);assert(p.ok&&p.deployAllowed===false,"valid catalog denied: "+p.reason);count++;return p};
  const bad=async(f,reason)=>{const p=await verify(f);assert(!p.ok&&p.deployAllowed===false&&p.reason===reason,"expected "+reason+", got "+p.reason);count++};
  const base=await sign(JSON.stringify(make())),accepted=await good(base);
  await good({...base,previous:{sequence:1,digest:accepted.digest}});
  await bad({...base,previous:{sequence:2,digest:accepted.digest}},"catalog-replay-or-conflict");
  await bad({...base,previous:{sequence:1,digest:"c".repeat(64)}},"catalog-replay-or-conflict");
  await bad({...base,previous:undefined},"invalid-trusted-state");
  await bad({...base,publicKey:other.publicKey},"signature-invalid");
  await bad({...base,publicKey:key.privateKey},"invalid-trusted-key");
  const altered=new Uint8Array(base.payload);altered[5]^=1;await bad({...base,payload:altered},"signature-invalid");
  await bad({...base,signature:base.signature.slice(0,63)},"invalid-envelope");
  const changed=async(edit,reason)=>{const c=make();edit(c);await bad(await sign(JSON.stringify(c)),reason)};
  await changed(c=>c.product="other-product","invalid-catalog");
  await changed(c=>c.expiresAt=now,"catalog-time-invalid");
  await changed(c=>c.issuedAt=now+1,"catalog-time-invalid");
  await changed(c=>c.expiresAt=now+604801,"catalog-time-invalid");
  await changed(c=>c.releases.push({...c.releases[0]}),"invalid-release");
  await changed(c=>c.releases[0].schemaMax=0,"invalid-release");
  await changed(c=>c.releases[0].artifactSha256="unverified","invalid-release");
  await changed(c=>c.releases[0].version="v1.0.0\n","invalid-release");
  await changed(c=>c.releases[0].deployCommand="not allowed","invalid-release");
  await bad(await sign(JSON.stringify(make()).replace('"sequence":1','"sequence":1,"sequence":1')),"invalid-catalog");
  assert(Object.isFrozen(accepted.catalog.releases[0]),"verified catalog mutable");count++;
  return count;
}

console.log("Signed catalog checks passed:",await runSignedCatalogTests(verifySignedReleaseCatalog,assert.ok));


async function runSignedTransitionTests(review,assert){
  const key=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  const now=1795737600,binding="a".repeat(64);
  const active={version:"v1.0.0",sourceSha:"a".repeat(40),artifactSha256:"a".repeat(64),workerVersionId:"11111111-1111-1111-1111-111111111111",approved:true,knownGood:true,securityBlocked:false,schemaMin:1,schemaMax:3};
  const target={...active,version:"v1.0.1",sourceSha:"b".repeat(40),artifactSha256:"b".repeat(64),workerVersionId:"22222222-2222-2222-2222-222222222222",tenantId:"synthetic-a",workerName:"stage-erp-a",bindingFingerprint:binding};
  const fixture=()=>({intent:{operation:"update",channel:"stable",tenantId:"synthetic-a",workerName:"stage-erp-a",expectedDeploymentId:"33333333-3333-3333-3333-333333333333",expectedArtifactSha256:target.artifactSha256,targetVersion:target.version,plannedSchemaVersion:2},observed:{tenantId:"synthetic-a",workerName:"stage-erp-a",deploymentId:"33333333-3333-3333-3333-333333333333",bindingFingerprint:binding,schemaVersion:2,operationInProgress:false,release:{...active}},target:{...target},evidence:{bindingOwnershipVerified:true,backupVerified:true,targetHealthChecksPassed:true,recoveryControllerHealthy:true,activeHealthChecksPassed:true,additiveMigrationVerified:true}});
  const entry=r=>Object.fromEntries(["version","sourceSha","artifactSha256","schemaMin","schemaMax","securityBlocked"].map(k=>[k,r[k]]));
  const sign=async(releases)=>{const payload=new TextEncoder().encode(JSON.stringify({product:"jupiterbd-erp",schemaVersion:1,sequence:1,issuedAt:now-1,expiresAt:now+3600,releases}));return {payload,signature:new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key.privateKey,payload)),publicKey:key.publicKey,now,previous:{sequence:0,digest:null}}};
  const envelope=await sign([entry(active),entry(target)]);let count=0;
  const good=async(t,e=envelope)=>{const r=await review({transition:t,catalogEnvelope:e});assert(r.eligibleForReview&&r.deployAllowed===false&&r.catalogSequence===1&&/^[a-f0-9]{64}$/.test(r.catalogDigest),"valid signed transition denied: "+JSON.stringify(r));count++};
  const bad=async(t,reason,e=envelope)=>{const r=await review({transition:t,catalogEnvelope:e});assert(!r.eligibleForReview&&r.deployAllowed===false&&r.errors.includes(reason),"expected "+reason+", got "+JSON.stringify(r));count++};
  await good(fixture());
  const altered=fixture();altered.target.artifactSha256="c".repeat(64);altered.intent.expectedArtifactSha256=altered.target.artifactSha256;await bad(altered,"target-not-in-signed-catalog");
  for(const k of ["sourceSha","schemaMin","schemaMax","securityBlocked"]){const f=fixture();f.target[k]=k==="sourceSha"?"c".repeat(40):k==="securityBlocked"?true:2;await bad(f,"target-not-in-signed-catalog")}
  const omitted=await sign([entry(active)]);await bad(fixture(),"target-not-in-signed-catalog",omitted);
  const noFallback=await sign([entry(target)]);await bad(fixture(),"active-not-in-signed-catalog",noFallback);
  const wrongActive=fixture();wrongActive.observed.release.securityBlocked=true;await bad(wrongActive,"active-not-in-signed-catalog");
  const forged=fixture();forged.target.signatureVerified=true;await bad(forged,"signed-catalog:invalid-envelope",{...envelope,signature:new Uint8Array()});
  const approval=fixture();approval.target.approved=false;await bad(approval,"target-not-approved-verified-safe");
  const noBackup=fixture();noBackup.evidence.backupVerified=false;await bad(noBackup,"missing-preflight-evidence");
  const rollback=fixture();rollback.intent.operation="rollback";rollback.observed.release={...target};rollback.target={...active,tenantId:"synthetic-a",workerName:"stage-erp-a",bindingFingerprint:binding};rollback.intent.expectedArtifactSha256=active.artifactSha256;rollback.intent.targetVersion=active.version;await good(rollback);
  rollback.evidence.activeHealthChecksPassed=false;await good(rollback);
  rollback.evidence.recoveryControllerHealthy=false;await bad(rollback,"missing-preflight-evidence");
  return count;
}
console.log("Signed transition binding checks passed:",await runSignedTransitionTests(reviewSignedCloudflareReleaseTransition,assert.ok));
