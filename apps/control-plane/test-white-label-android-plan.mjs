import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {planWhiteLabelAndroid,planUniversalAppDirectory} from "./white-label-android-plan.mjs";
const existingExpo=JSON.parse(readFileSync(new URL("../mobile/app.json",import.meta.url),"utf8"));
const legacy=existingExpo.expo;
const expectedSourceSha="a".repeat(40),existingSigningSha256="f".repeat(64);
const tenant=(tag,digit)=>({tenantId:"isp-"+tag,workerName:"worker-"+tag,domains:["erp."+tag+".example.test"],databaseId:digit.repeat(8)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(12),cacheNamespaceId:digit.repeat(32),buckets:{CUSTOMER_DOCUMENTS:tag+"-docs",BRAND_ASSETS:tag+"-brand",BACKUPS:tag+"-backup",MOBILE_APP_DOWNLOADS:tag+"-apk"},credentialScope:"key-"+tag,whiteLabelAppId:"example.isp."+tag});
const build=(tag,digit)=>({tenantId:"isp-"+tag,hostname:"erp."+tag+".example.test",displayName:"ISP "+tag.toUpperCase(),expoOwner:"test-owner",expoSlug:"isp-"+tag,expoProjectId:digit.repeat(8)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(12),scheme:"isp-"+tag,signingCertificateSha256:digit.repeat(64)});
const fixture=()=>({installationManifest:{schemaVersion:1,tenants:[tenant("a","1"),tenant("b","2")]},preview:{sourceSha:expectedSourceSha,builds:[build("a","3"),build("b","4")]},existingExpo,existingSigningSha256,expectedSourceSha});
const original=JSON.stringify(existingExpo);
const plan=planWhiteLabelAndroid(fixture());
assert.equal(plan.plans.length,2);
assert.equal(plan.plans[0].apiOrigin,"https://erp.a.example.test");
assert.equal(plan.plans[1].expoOverrides.android.package,"example.isp.b");
assert.equal(plan.plans[0].sourceSha,expectedSourceSha);
assert.ok(plan.plans.every(p=>p.releaseAllowed===false&&p.mode==="white-label-preview"));
assert.equal(JSON.stringify(existingExpo),original);
const reject=(mutate,message)=>{const f=fixture();mutate(f);assert.throws(()=>planWhiteLabelAndroid(f),undefined,message)};
reject(f=>f.preview.sourceSha="b".repeat(40),"stale source");
reject(f=>f.expectedSourceSha="","missing source");
reject(f=>f.existingSigningSha256="","missing base signing identity");
reject(f=>f.preview.builds[0].tenantId="unknown","unknown ISP");
reject(f=>delete f.installationManifest.tenants[0].whiteLabelAppId,"universal-only tenant");
reject(f=>f.preview.builds[0].hostname=f.preview.builds[1].hostname,"cross-tenant host");
for(const host of ["http://erp.a.example.test","erp.a.example.test:443","erp.a.example.test/path","erp.a.example.test@evil.example.test","ERP.A.EXAMPLE.TEST"])reject(f=>f.preview.builds[0].hostname=host,"unregistered origin");
reject(f=>{f.installationManifest.tenants[0].domains=["erp.jupiterbd.net"];f.preview.builds[0].hostname="erp.jupiterbd.net"},"legacy origin");
reject(f=>f.installationManifest.tenants[0].whiteLabelAppId=legacy.android.package,"existing package");
reject(f=>f.preview.builds[0].expoProjectId=legacy.extra.eas.projectId,"existing project");
reject(f=>{f.preview.builds[0].expoOwner=legacy.owner;f.preview.builds[0].expoSlug=legacy.slug},"existing owner/project slug");
reject(f=>f.preview.builds[0].scheme=legacy.scheme,"existing deep link");
reject(f=>f.preview.builds[0].signingCertificateSha256=existingSigningSha256,"existing signing identity");
for(const key of ["expoProjectId","expoSlug","scheme","signingCertificateSha256"])reject(f=>f.preview.builds[1][key]=f.preview.builds[0][key],"duplicate "+key);
reject(f=>f.preview.builds[1]={...f.preview.builds[0]},"duplicate tenant");
reject(f=>f.preview.builds[0].displayName="bad\u202e name","misleading brand");
reject(f=>f.preview.builds[0].expoToken="secret","credentials must never be in plan");
reject(f=>f.installationManifest.tenants[1].databaseId=f.installationManifest.tenants[0].databaseId,"shared business database");
console.log("PASS isolated white-label preview plan: tenant/domain scope, reserved Jupiter identity, duplicate signing/project/package prevention and reviewed source SHA; no build/publish");


// Universal app directory remains an offline, non-publishing projection of
// independently verified tenant/domain/brand assertions; NOT a live resolver.
const verified=tag=>({tenantId:"isp-"+tag,hostname:"erp."+tag+".example.test",
 name:"ISP "+tag.toUpperCase(),logoAssetId:"logo-"+tag,primaryColor:"#123B54",
 verified:true,active:true});
const universal=()=>({installationManifest:fixture().installationManifest,
 verifiedTenants:[verified("b"),verified("a")],expectedSourceSha});
const dir=planUniversalAppDirectory(universal());
assert.equal(dir.mode,"universal-directory-preview");
assert.equal(dir.releaseAllowed,false);
assert.deepEqual(dir.entries.map(x=>x.tenantId),["isp-a","isp-b"]);
assert.deepEqual(dir.entries.map(x=>x.origin),["https://erp.a.example.test","https://erp.b.example.test"]);
assert.equal(dir.entries[0].logoAssetId,"logo-a");
const rejectUniversal=(mutate)=>{const input=universal();mutate(input);
 assert.throws(()=>planUniversalAppDirectory(input));};
rejectUniversal(x=>x.verifiedTenants[0].verified=false);
rejectUniversal(x=>x.verifiedTenants[0].active=false);
rejectUniversal(x=>x.verifiedTenants[0].tenantId="unregistered");
rejectUniversal(x=>x.verifiedTenants[0].hostname="erp.a.example.test");
rejectUniversal(x=>x.verifiedTenants[0].hostname="https://erp.b.example.test");
rejectUniversal(x=>x.verifiedTenants[0].logoAssetId="https://evil.invalid/logo.png");
rejectUniversal(x=>x.verifiedTenants[0].primaryColor="var(--red)");
rejectUniversal(x=>x.verifiedTenants[0].name="Bad\u202eName");
rejectUniversal(x=>x.verifiedTenants[0].token="forbidden");
rejectUniversal(x=>x.verifiedTenants.push({...verified("a")}));
rejectUniversal(x=>x.expectedSourceSha="old");
rejectUniversal(x=>x.installationManifest.tenants[1].cacheNamespaceId=x.installationManifest.tenants[0].cacheNamespaceId);
console.log("PASS Universal ISP directory preview: explicit verification, active tenancy, declared exact origins, safe branding and tenant isolation");
