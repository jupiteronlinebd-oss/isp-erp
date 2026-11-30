import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import worker from "./worker.mjs";
import {rehearseStageRelease,rehearseAutomaticStageUpdate,readStageProviderStatus,executeReservedCloudflareStageDeployment} from "./releases.mjs";
const sqlite=new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("./schema.sql",import.meta.url),"utf8"));
class Statement{
 constructor(sql,args=[]){this.sql=sql;this.args=args}
 bind(...args){return new Statement(this.sql,args)}
 all(){return {results:sqlite.prepare(this.sql).all(...this.args)}}
 first(){return sqlite.prepare(this.sql).get(...this.args)||null}
 run(){return {meta:sqlite.prepare(this.sql).run(...this.args)}}
}
const db={prepare:sql=>new Statement(sql),batch:async statements=>{sqlite.exec("BEGIN");try{const r=statements.map(s=>s.run());sqlite.exec("COMMIT");return r}catch(e){sqlite.exec("ROLLBACK");throw e}}};
const origin="https://master.example.test",env={CONTROL_DB:db,MASTER_ORIGIN:origin,MASTER_ACCESS_AUD:"fixture-master",MASTER_EMAIL_ALLOWLIST:"master@example.test"};
const access={aud:"fixture-master",getIdentity:async()=>({email:"master@example.test"})};
const ctx={access};
const call=(path,options={},e=env,c=ctx)=>worker.fetch(new Request(origin+path,options),e,c);
const create=(id,name,host,overrides={},e=env,c=ctx)=>call("/tenants",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({tenant_id:id,display_name:name,hostname:host}),...overrides},e,c);
let result=await call("/api/tenants",{},env,{});
assert.equal(result.status,403);

 // Deferred Access: none of the existing registry or release endpoints may
 // reach D1 or release storage while activation is incomplete or identity is invalid.
 const protectedRoutes=[
  ["/","GET"],["/api/tenants","GET"],["/tenants","POST"],["/demos","GET"],["/demos","POST"],
  ["/tenants/configure?tenant_id=isp-a","GET"],["/tenants/configure","POST"],
  ["/system-update","GET"],["/system-update/catalog","POST"],
  ["/system-update/policy","POST"],["/system-update/preview?version=1.0.0","GET"],
  ["/system-update/preview","POST"]
 ];
 let storageTouches=0;
 const deniedStorage={CONTROL_DB:{prepare(){storageTouches++;throw Error("Unexpected D1 access")},batch(){storageTouches++;throw Error("Unexpected D1 write")}},RELEASE_CATALOG:{get(){storageTouches++;throw Error("Unexpected R2 access")}}};
 const cases=[
  [{},{}],
  [{...env,MASTER_ORIGIN:undefined},ctx],
  [{...env,MASTER_ACCESS_AUD:undefined},ctx],
  [{...env,MASTER_EMAIL_ALLOWLIST:undefined},ctx],
  [env,{}],
  [env,{access:{aud:"fixture-master"}}],
  [env,{access:{...access,aud:"other-app"}}],
  [env,{access:{...access,getIdentity:async()=>({email:"not-allowed@example.test"})}}],
  [env,{access:{...access,getIdentity:async()=>{throw Error("Access unavailable")}}}]
 ];
 for(const [path,method] of protectedRoutes){
  const headers={Origin:origin,"Cf-Access-Authenticated-User-Email":"master@example.test","Cf-Access-Jwt-Assertion":"forged","Cookie":"CF_Authorization=forged; jupiter_session=fixture"};
  for(const [configuration,context] of cases){
   const response=await call(path,{method,headers},{...configuration,...deniedStorage},context);
   assert.equal(response.status,403,"Deferred Access must deny "+method+" "+path);
   assert.equal(response.headers.get("Cache-Control"),"private, no-store");
  }
 }
 assert.equal(storageTouches,0,"Denied requests must not touch control-plane storage");
 console.log("PASS deferred Access: all existing registry/release routes fail closed without storage access");
assert.equal((await call("/",{headers:{"Cf-Access-Authenticated-User-Email":"master@example.test","Cf-Access-Jwt-Assertion":"forged","Cookie":"jupiter_session=fixture"}},env,{})).status,403);
assert.equal((await call("/",{},env,{access:{...access,aud:"tenant-erp"}})).status,403);
assert.equal((await call("/",{},env,{access:{...access,getIdentity:async()=>({email:"tenant@example.test"})}})).status,403);
assert.equal((await call("/",{},env,{access:{...access,getIdentity:async()=>{throw Error("Access unavailable")}}})).status,403);
assert.equal((await call("/",{},{...env,MASTER_EMAIL_ALLOWLIST:""})).status,403);
assert.equal((await call("/",{},{...env,MASTER_ORIGIN:"http://master.example.test"})).status,403);
assert.equal((await worker.fetch(new Request("https://erp.example.test/"),env,ctx)).status,403);
assert.equal((await call("/",{},{...env,CONTROL_DB:undefined})).status,503);
assert.equal((await create("isp-a","ISP A","erp.a.example.test",{headers:{Origin:"https://other.example.test","Content-Type":"application/x-www-form-urlencoded"}})).status,403);
assert.equal((await create("isp-a","ISP A","erp.a.example.test",{},env,{})).status,403);
for(const host of ["http://erp.a.example.test","192.0.2.1","erp.a.example.test:443","0x7f.0x0.0x0.0x1","*.example.test"])assert.equal((await create("isp-a","ISP A",host)).status,400);
assert.equal((await create("ISP-A","ISP A","erp.a.example.test")).status,400);
assert.equal((await create("isp-a","x".repeat(5000),"erp.a.example.test")).status,400);
assert.equal((await create("isp-a","ISP A","master.example.test")).status,409);
assert.equal((await create("isp-a","<script>alert(1)</script>","erp.a.example.test")).status,303);
assert.equal((await create("isp-a","Other","erp.b.example.test")).status,409);
assert.equal((await create("isp-b","ISP B","erp.a.example.test")).status,409);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_tenants").get().n,1);
assert.equal(sqlite.prepare("SELECT state FROM saas_tenants WHERE tenant_id='isp-a'").get().state,"pending");
assert.equal(sqlite.prepare("SELECT verified_at_ms FROM saas_domains").get().verified_at_ms,null);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_control_audit").get().n,1);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_licenses").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_module_grants").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_resource_assignments").get().n,0);
sqlite.exec("CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON saas_control_audit WHEN NEW.tenant_id='isp-b' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await create("isp-b","ISP B","erp.b.example.test")).status,503);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_tenants").get().n,1);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_domains").get().n,1);
result=await call("/api/tenants");
assert.equal(result.status,200);
assert.equal(result.headers.get("Cache-Control"),"private, no-store");
const listing=await result.json();assert.equal(listing.tenants.length,1);assert.equal(listing.tenants[0].verified_domains,0);
assert.equal((await call("/?after=%27%20OR%201=1")).status,400);
result=await call("/");
const html=await result.text();assert.ok(html.includes("&lt;script&gt;"));assert.ok(!html.includes("<script>"));assert.ok(result.headers.get("Content-Security-Policy").includes("frame-ancestors 'none'"));
assert.equal((await call("/api/tenants",{method:"POST"})).status,405);
assert.equal((await call("/api/activate",{method:"POST"})).status,404);

// Pending-only license/module/limit configuration, with atomic revision and audit.
const catalog=sqlite.prepare("SELECT module_key FROM saas_module_catalog ORDER BY module_key").all().map(r=>r.module_key);
const makeSettings=(id="isp-a",rev="0",changes={})=>{
 const values={tenant_id:id,revision:rev,term:"monthly",starts:"2026-12-01",expires:"2027-01-01",...Object.fromEntries(catalog.map(k=>["module."+k,k==="billing"?"1":"0"])),...Object.fromEntries(["clients","staff","routers","olts","switches"].map(k=>["limit."+k,k==="clients"?"1000":"unlimited"])),...changes};
 return new URLSearchParams(values);
};
const configure=(form,headers={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},context=ctx)=>call("/tenants/configure",{method:"POST",headers,body:form},env,context);
assert.equal((await call("/tenants/configure?tenant_id=isp-a")).status,200);
assert.ok((await (await call("/tenants/configure?tenant_id=isp-a")).text()).includes("Save pending configuration"));
assert.equal((await configure(makeSettings(),{Origin:"https://other.example.test","Content-Type":"application/x-www-form-urlencoded"})).status,403);
assert.equal((await configure(makeSettings(),undefined,{})).status,403);
for(const changes of [{term:"other"},{term:"lifetime"},{expires:"2026-11-01"},{starts:"2026-02-30"},{"limit.clients":"-1"},{"limit.clients":"1.5"},{"limit.clients":"9007199254740992"},{"module.billing":"true"},{"module.fake":"1"}]){
 assert.equal((await configure(makeSettings("isp-a","0",changes))).status,400);
}
assert.equal((await configure(makeSettings())).status,303);
const readyPage=await (await call("/tenants/configure?tenant_id=isp-a")).text();
assert.ok(readyPage.includes("Activation prerequisites"));
assert.ok(readyPage.includes("Consistent saved configuration: <strong>Ready</strong>"));
assert.ok(readyPage.includes("Independent resource, credential, runtime and activation acceptance: <strong>Pending</strong>"));

assert.equal(sqlite.prepare("SELECT state FROM saas_tenants WHERE tenant_id='isp-a'").get().state,"pending");
assert.equal(sqlite.prepare("SELECT term FROM saas_licenses WHERE tenant_id='isp-a'").get().term,"monthly");
assert.equal(sqlite.prepare("SELECT enabled FROM saas_module_grants WHERE tenant_id='isp-a' AND module_key='billing'").get().enabled,1);
assert.equal(sqlite.prepare("SELECT enabled FROM saas_module_grants WHERE tenant_id='isp-a' AND module_key='payments'").get().enabled,0);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='clients'").get().max_count,1000);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='staff'").get().max_count,null);
assert.equal((await configure(makeSettings("isp-a","0",{"limit.clients":"99"}))).status,409);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='clients'").get().max_count,1000);
assert.equal((await configure(makeSettings("isp-a","1",{term:"lifetime",expires:"","limit.clients":"unlimited","module.billing":"0"}))).status,303);
assert.equal(sqlite.prepare("SELECT expires_at_ms FROM saas_licenses WHERE tenant_id='isp-a'").get().expires_at_ms,null);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_pending_config_revisions WHERE tenant_id='isp-a'").get().n,2);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_control_audit WHERE tenant_id='isp-a' AND action='tenant.configure_pending'").get().n,2);
sqlite.exec("DROP TRIGGER fixture_audit_failure");
assert.equal((await create("isp-b","ISP B","erp.b.example.test")).status,303);
assert.equal((await configure(makeSettings("isp-b","0",{"limit.clients":"7"}))).status,303);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='clients'").get().max_count,null);
sqlite.exec("CREATE TRIGGER fixture_config_failure BEFORE INSERT ON saas_control_audit WHEN NEW.action='tenant.configure_pending' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await configure(makeSettings("isp-b","1",{"limit.clients":"999"}))).status,503);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-b' AND resource_key='clients'").get().max_count,7);
assert.equal(sqlite.prepare("SELECT MAX(revision) r FROM saas_pending_config_revisions WHERE tenant_id='isp-b'").get().r,1);
sqlite.exec("UPDATE saas_tenants SET state='suspended' WHERE tenant_id='isp-a'");
assert.equal((await call("/tenants/configure?tenant_id=isp-a")).status,404);
assert.equal((await configure(makeSettings("isp-a","2"))).status,409);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_resource_assignments").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_domains WHERE verified_at_ms IS NOT NULL").get().n,0);
console.log("PASS pending configuration: invalid and stale forms, license types, explicit module grants/limits, per-ISP isolation, atomic rollback, no activation");


// Independently authenticated signed catalog admission; no provider writes.
const catalogKey=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
const pinnedJwk=JSON.stringify(await crypto.subtle.exportKey("jwk",catalogKey.publicKey));
const catalogNow=Math.floor(Date.now()/1000);
const catalogRecord=(version,letter)=>({version,sourceSha:letter.repeat(40),artifactSha256:letter.repeat(64),schemaMin:1,schemaMax:3,securityBlocked:false});
const releaseA=catalogRecord("v1.0.0","a");
const releaseB=catalogRecord("v1.0.1","b");
const makeCatalog=(sequence,releases,expiresAt=catalogNow+3600)=>({product:"jupiterbd-erp",schemaVersion:1,sequence,issuedAt:catalogNow-10,expiresAt,releases});
async function catalogEnvironment(value,key=catalogKey.privateKey,jwk=pinnedJwk) {
 const payload=new TextEncoder().encode(JSON.stringify(value));
 const sig=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,payload));
 const objects={"catalog/current.json":payload,"catalog/current.sig":sig};
 return {...env,RELEASE_CATALOG_PUBLIC_JWK:jwk,RELEASE_CATALOG:{get:async name=>objects[name]?{size:objects[name].length,arrayBuffer:async()=>objects[name].slice().buffer}:null}};
}
const refresh=(e,headers={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},context=ctx,body="action=refresh")=>call("/system-update/catalog",{method:"POST",headers,body},e,context);
const catalogCount=()=>sqlite.prepare("SELECT count(*) AS n FROM saas_release_catalog_admissions").get().n;
assert.equal((await call("/system-update")).status,200);
assert.ok((await (await call("/")).text()).includes("/system-update"));
assert.equal((await call("/system-update",{},env,{})).status,403);
assert.equal((await refresh(env)).status,503);
const c1=await catalogEnvironment(makeCatalog(1,[releaseA]));
assert.equal((await refresh(c1,{Origin:"https://attacker.example.test","Content-Type":"application/x-www-form-urlencoded"})).status,403);
assert.equal((await refresh(c1,undefined,{})).status,403);
assert.equal((await refresh(c1,undefined,ctx,"action=refresh&worker=isp-erp")).status,400);
assert.equal((await refresh(c1)).status,303);
assert.equal(catalogCount(),1);
assert.equal((await refresh(c1)).status,303);
assert.equal(catalogCount(),1);
const releasePage=await (await call("/system-update",{},c1)).text();
assert.ok(releasePage.includes("v1.0.0"));
assert.ok(releasePage.includes("deployment not approved"));
const c2=await catalogEnvironment(makeCatalog(2,[releaseA,releaseB]));
assert.equal((await refresh(c2)).status,303);
assert.equal(catalogCount(),2);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_release_artifact_registry").get().n,2);
assert.equal((await refresh(c1)).status,409);
const remap=await catalogEnvironment(makeCatalog(3,[{...releaseA,sourceSha:"c".repeat(40)},releaseB]));
assert.equal((await refresh(remap)).status,409);
assert.equal(catalogCount(),2);
const otherKey=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
assert.equal((await refresh(await catalogEnvironment(makeCatalog(3,[releaseA,releaseB]),otherKey.privateKey))).status,409);
assert.equal((await refresh(await catalogEnvironment(makeCatalog(3,[releaseA,releaseB]),otherKey.privateKey,JSON.stringify(await crypto.subtle.exportKey("jwk",otherKey.publicKey))))).status,409);
assert.equal((await refresh(await catalogEnvironment(makeCatalog(3,[releaseA,releaseB],catalogNow-1)))).status,409);
sqlite.exec("CREATE TRIGGER fixture_release_failure BEFORE INSERT ON saas_release_artifact_registry WHEN NEW.version='v1.0.2' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await refresh(await catalogEnvironment(makeCatalog(3,[releaseA,releaseB,catalogRecord("v1.0.2","c")])))).status,409);
assert.equal(catalogCount(),2);
sqlite.exec("DROP TRIGGER fixture_release_failure");
const revocation=await catalogEnvironment(makeCatalog(3,[{...releaseA,securityBlocked:true},releaseB]));
assert.equal((await refresh(revocation)).status,303);
assert.ok((await (await call("/system-update",{},revocation)).text()).includes("Security blocked"));
const concurrentA=await catalogEnvironment(makeCatalog(4,[releaseA,releaseB,catalogRecord("v1.0.2","c")]));
const concurrentB=await catalogEnvironment(makeCatalog(4,[releaseA,releaseB,catalogRecord("v1.0.3","d")]));
const concurrent=await Promise.all([refresh(concurrentA),refresh(concurrentB)]);
assert.deepEqual(concurrent.map(r=>r.status).sort(),[303,409]);
assert.equal(catalogCount(),4);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_release_artifact_registry").get().n,3);
assert.throws(()=>sqlite.exec("UPDATE saas_release_artifact_registry SET source_sha='x'"));
assert.throws(()=>sqlite.exec("DELETE FROM saas_release_catalog_admissions"));
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_resource_assignments").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_tenants WHERE state='active'").get().n,0);
console.log("PASS independent Master Admin signed catalog admission, replay/key/identity checks, transactional conflict and read-only release UI");


// Owner-approved default ON is a desired policy, not an effective activation.
const policyState=()=>sqlite.prepare("SELECT revision,auto_update,auto_rollback,channel FROM saas_release_policy_revisions ORDER BY revision DESC LIMIT 1").get();
const policyForm=(revision,update,rollback)=>new URLSearchParams({revision:String(revision),auto_update:String(update),auto_rollback:String(rollback)});
const policyPost=(body,headers={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},context=ctx)=>call("/system-update/policy",{method:"POST",headers,body},env,context);
assert.equal(policyState().auto_update,1);
assert.equal(policyState().auto_rollback,1);
assert.equal(policyState().channel,"stable");
const autoPage=await (await call("/system-update")).text();
assert.ok(autoPage.includes("Auto Update: ON requested"));
assert.ok(autoPage.includes("Auto Rollback: ON requested"));
assert.ok(autoPage.includes("Effective automatic deployment: NOT ACTIVE"));
assert.equal((await policyPost(policyForm(1,0,0),undefined,{})).status,403);
assert.equal((await policyPost(policyForm(1,0,0),{Origin:"https://tenant.example.test","Content-Type":"application/x-www-form-urlencoded"})).status,403);
for(const body of ["revision=1&auto_update=1&auto_rollback=true","revision=1&auto_update=0&auto_rollback=0&channel=beta","revision=1&auto_update=0&auto_update=1&auto_rollback=0","revision=01&auto_update=0&auto_rollback=0"]){
 assert.equal((await policyPost(body)).status,400);
}
assert.equal((await policyPost(policyForm(1,0,1))).status,303);
assert.equal(policyState().revision,2);
assert.equal(policyState().auto_update,0);
assert.equal((await policyPost(policyForm(1,1,1))).status,409);
assert.equal((await policyPost(policyForm(2,0,1))).status,303);
assert.equal(policyState().revision,2);
const simultaneous=await Promise.all([policyPost(policyForm(2,1,0)),policyPost(policyForm(2,0,0))]);
assert.deepEqual(simultaneous.map(x=>x.status).sort(),[303,409]);
assert.equal(policyState().revision,3);
assert.equal((await policyPost(policyForm(3,1,1))).status,303);
assert.equal(policyState().auto_update,1);
assert.equal(policyState().auto_rollback,1);
sqlite.exec(readFileSync(new URL("./schema.sql",import.meta.url),"utf8"));
assert.equal(policyState().revision,4);
// NULL on INTEGER PRIMARY KEY can allocate a new row. Stale CAS must abort, not insert.
assert.throws(()=>sqlite.prepare("INSERT INTO saas_release_policy_revisions(revision,auto_update,auto_rollback,channel,actor_subject) VALUES((SELECT CASE WHEN MAX(revision)=? THEN ? ELSE 0 END FROM saas_release_policy_revisions),0,0,\'stable\',\'fixture\')").run(1,2));
assert.equal(policyState().revision,4);
assert.equal((await policyPost("revision=4%0A&auto_update=0&auto_rollback=0")).status,400);
assert.throws(()=>sqlite.exec("UPDATE saas_release_policy_revisions SET auto_update=0"));
assert.throws(()=>sqlite.exec("DELETE FROM saas_release_policy_revisions"));
console.log("PASS stable automatic release preferences: default ON, authenticated changes, revision conflicts, immutable audit and no activation");


// Exact-artifact signed preview and owner review; no activation.
const featureRelease=catalogRecord("v1.1.0","f");
const featureEnv=await catalogEnvironment(makeCatalog(5,[releaseA,releaseB,featureRelease]));
assert.equal((await refresh(featureEnv)).status,303);
const featureCatalog=sqlite.prepare("SELECT digest FROM saas_release_catalog_admissions ORDER BY sequence DESC LIMIT 1").get().digest;
const featureTarget={worker:"stage-erp-a",origin:"https://stage-erp-a.example.test"};
const featureReceipt={product:"jupiterbd-erp-feature-preview",schemaVersion:1,catalogDigest:featureCatalog,version:featureRelease.version,sourceSha:featureRelease.sourceSha,artifactSha256:featureRelease.artifactSha256,previewWorker:featureTarget.worker,previewOrigin:featureTarget.origin,previewDeploymentId:"11111111-1111-1111-1111-111111111111",issuedAt:catalogNow-10,expiresAt:catalogNow+1200,changedModules:["Billing","Client list"],summary:"Feature <review>"};
const previewFixture=async(receipt=featureReceipt,key=catalogKey.privateKey,targets=[featureTarget])=>{
 const payload=new TextEncoder().encode(JSON.stringify(receipt)),signature=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,payload));
 const id=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",payload)),b=>b.toString(16).padStart(2,"0")).join("");
 const path="previews/"+featureRelease.artifactSha256;
 const objects={[path+".json"]:payload,[path+".sig"]:signature};
 return {id,e:{...featureEnv,RELEASE_PREVIEW_TARGETS:JSON.stringify(targets),RELEASE_CATALOG:{get:async name=>objects[name]?{size:objects[name].length,arrayBuffer:async()=>objects[name].slice().buffer}:null}}};
};
const f1=await previewFixture();
const previewPath="/system-update/preview?version="+encodeURIComponent(featureRelease.version);
const previewPost=(f,revision=0,decision="approved",headers={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},context=ctx,confirm="reviewed")=>call("/system-update/preview",{method:"POST",headers,body:new URLSearchParams({version:featureRelease.version,catalog_digest:featureCatalog,receipt_digest:f.id,revision:String(revision),decision,confirmation:confirm})},f.e,context);
const previewCount=()=>sqlite.prepare("SELECT count(*) AS n FROM saas_feature_preview_reviews").get().n;
assert.equal((await call(previewPath,{},f1.e,{})).status,403);
assert.equal((await call(previewPath,{},featureEnv)).status,503);
assert.equal((await call(previewPath,{},f1.e)).status,200);
const previewHtml=await (await call(previewPath,{},f1.e)).text();
assert.ok(previewHtml.includes("https://stage-erp-a.example.test/"));
assert.ok(previewHtml.includes("Feature &lt;review&gt;"));
assert.ok(previewHtml.includes("records a decision only"));
assert.equal((await previewPost(f1,0,"approved",{Origin:"https://tenant.example.test","Content-Type":"application/x-www-form-urlencoded"})).status,403);
assert.equal((await previewPost(f1,0,"approved",undefined,{})).status,403);
assert.equal((await previewPost(f1,0,"approved",undefined,ctx,"")).status,400);
assert.equal((await previewPost(f1)).status,303);
assert.equal(previewCount(),1);
assert.equal((await previewPost(f1)).status,409);
assert.equal((await previewPost(f1,1,"rejected")).status,303);
assert.equal(previewCount(),2);
assert.ok((await (await call(previewPath,{},f1.e)).text()).includes("Decision: rejected"));
const changedPreview=await previewFixture({...featureReceipt,previewDeploymentId:"22222222-2222-2222-2222-222222222222"});
assert.ok((await (await call(previewPath,{},changedPreview.e)).text()).includes("Awaiting review"));
assert.equal((await previewPost({...changedPreview,id:f1.id},2)).status,409);
const badSigner=await previewFixture(featureReceipt,otherKey.privateKey);
assert.equal((await call(previewPath,{},badSigner.e)).status,409);
const unsafe=await previewFixture({...featureReceipt,previewOrigin:"https://erp.jupiterbd.net"},catalogKey.privateKey,[{worker:featureTarget.worker,origin:"https://erp.jupiterbd.net"}]);
assert.equal((await call(previewPath,{},unsafe.e)).status,409);
const foreign=await previewFixture({...featureReceipt,catalogDigest:"0".repeat(64)});
assert.equal((await call(previewPath,{},foreign.e)).status,409);
const stale=await previewFixture({...featureReceipt,expiresAt:catalogNow-1});
assert.equal((await call(previewPath,{},stale.e)).status,409);
const double=await Promise.all([previewPost(changedPreview,2,"approved"),previewPost(changedPreview,2,"rejected")]);
assert.deepEqual(double.map(x=>x.status).sort(),[303,409]);
assert.equal(previewCount(),3);
assert.throws(()=>sqlite.exec("DELETE FROM saas_feature_preview_reviews"));
assert.throws(()=>sqlite.exec("UPDATE saas_feature_preview_reviews SET decision='approved'"));
console.log("PASS feature preview review: signed exact-artifact receipt, safe origin, authenticated immutable decision, stale/concurrent denial; no deployment");

// Synthetic provider execution rehearsal; never configure a real binding.
assert.equal((await previewPost(changedPreview,3,"approved")).status,303);
sqlite.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('worker',?,'isp-b')").run(featureTarget.worker);
sqlite.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES(?,'isp-b',?)").run(new URL(featureTarget.origin).hostname,catalogNow*1000);
const rehearsalEnv={...changedPreview.e,STAGE_RELEASE_REHEARSAL:"synthetic-only"};
const id=n=>String(n).padStart(8,"0")+"-1111-1111-1111-111111111111";
const fingerprints="7".repeat(64);
const providerVersions={
 [releaseB.version]:{...releaseB,workerVersionId:id(11),knownGood:true,approved:true},
 [featureRelease.version]:{...featureRelease,workerVersionId:id(12),knownGood:true,approved:true}
};
let activeRelease=providerVersions[releaseB.version],deploymentId=id(21),nextDeployment=22,applyCalls=0,readbackFails=false,loseResponse=false;
const scope={tenantId:"isp-b",workerName:featureTarget.worker};
const evidence={bindingOwnershipVerified:true,backupVerified:true,targetHealthChecksPassed:true,recoveryControllerHealthy:true,activeHealthChecksPassed:true};
const adapter={
 mode:"synthetic",
 async observe({targetVersion}){return {observed:{...scope,deploymentId,release:activeRelease,operationInProgress:false,bindingFingerprint:fingerprints,schemaVersion:2},target:{...providerVersions[targetVersion],...scope,bindingFingerprint:fingerprints},evidence}},
 async apply(request){
  applyCalls++;assert.equal(request.expectedDeploymentId,deploymentId);
  activeRelease=Object.values(providerVersions).find(v=>v.workerVersionId===request.targetWorkerVersionId);
  assert.equal(activeRelease.artifactSha256,request.artifactSha256);deploymentId=id(nextDeployment++);
  if(loseResponse)throw Error("synthetic lost response after write");
 },
 async readback(){return {...scope,deploymentId,workerVersionId:activeRelease.workerVersionId,artifactSha256:activeRelease.artifactSha256,bindingFingerprint:fingerprints,schemaVersion:2,healthChecksPassed:!readbackFails}}
};
const makeIntent=(operation="update",targetVersion=featureRelease.version)=>({...scope,operation,channel:"stable",expectedDeploymentId:deploymentId,targetVersion,expectedArtifactSha256:providerVersions[targetVersion].artifactSha256,plannedSchemaVersion:2,catalogDigest:featureCatalog,policyRevision:policyState().revision,previewRevision:4,previewReceiptDigest:changedPreview.id});
const invoke=(n,intent=makeIntent(),e=rehearsalEnv,a=adapter)=>rehearseStageRelease(e,{attemptId:id(n),intent,actor:"fixture-operator",adapter:a},catalogNow);
const attempts=()=>sqlite.prepare("SELECT count(*) n FROM saas_stage_release_attempts").get().n;
assert.equal((await invoke(31,makeIntent(),changedPreview.e)).ok,false);
assert.equal((await invoke(32,{...makeIntent(),workerName:"isp-erp"})).ok,false);
assert.equal((await invoke(33,{...makeIntent(),tenantId:"isp-a"})).ok,false);
assert.equal((await invoke(34,{...makeIntent(),policyRevision:1})).ok,false);
assert.equal((await invoke(35,{...makeIntent(),previewRevision:3})).ok,false);
assert.equal((await invoke(36,{...makeIntent(),expectedDeploymentId:id(999)})).ok,false);
assert.equal((await invoke(37,{...makeIntent(),plannedSchemaVersion:3})).ok,false);
assert.equal(attempts(),0);assert.equal(applyCalls,0);

const automatic=(n,e=rehearsalEnv,a=adapter,overrides={})=>rehearseAutomaticStageUpdate(e,{attemptId:id(n),...scope,actor:"fixture-automatic",adapter:a,...overrides},catalogNow);
assert.equal((await automatic(301,changedPreview.e)).reason,"automatic-rehearsal-disabled");
assert.equal((await automatic(302,rehearsalEnv,adapter,{workerName:"isp-erp"})).reason,"automatic-rehearsal-disabled");
assert.equal((await policyPost(policyForm(policyState().revision,0,1))).status,303);
assert.equal((await automatic(303)).reason,"automatic-update-off");
assert.equal((await rehearseStageRelease(rehearsalEnv,{attemptId:id(304),intent:makeIntent(),actor:"fixture-automatic",adapter,trigger:"automatic"},catalogNow)).ok,false);
assert.equal(attempts(),0);assert.equal(applyCalls,0);
assert.equal((await policyPost(policyForm(policyState().revision,1,1))).status,303);
assert.equal((await automatic(305,{...rehearsalEnv,RELEASE_CATALOG:{get:async()=>null}})).reason,"automatic-preview-approval-required");
let changedPolicy=false;
const policyRace={...adapter,async observe(q){const result=await adapter.observe(q);if(!changedPolicy){changedPolicy=true;assert.equal((await policyPost(policyForm(policyState().revision,0,1))).status,303)}return result}};
assert.equal((await automatic(306,rehearsalEnv,policyRace)).ok,false);
assert.equal(attempts(),0);assert.equal(applyCalls,0);
assert.equal((await policyPost(policyForm(policyState().revision,1,1))).status,303);
let afterLockObservations=0;
const afterLockPause={...adapter,async observe(q){const result=await adapter.observe(q);if(++afterLockObservations===3)assert.equal((await policyPost(policyForm(policyState().revision,0,1))).status,303);return result}};
assert.equal((await automatic(308,rehearsalEnv,afterLockPause)).ok,false);
assert.equal(applyCalls,0);
assert.equal(sqlite.prepare("SELECT outcome FROM saas_stage_release_attempt_results WHERE attempt_id=?").get(id(308)).outcome,"cancelled");
assert.equal((await policyPost(policyForm(policyState().revision,1,1))).status,303);
// Lost provider response is resolved by exact readback, never repeated.
loseResponse=true;
const up=await automatic(38);assert.equal(up.ok,true);assert.equal(up.deployAllowed,false);assert.equal(applyCalls,1);
assert.equal(activeRelease.version,featureRelease.version);
assert.equal((await automatic(307)).reason,"automatic-no-newer-stable-release");assert.equal(applyCalls,1);
assert.equal(sqlite.prepare("SELECT outcome FROM saas_stage_release_attempt_results WHERE attempt_id=?").get(id(38)).outcome,"verified");
loseResponse=false;
console.log("PASS automatic stage selection: ON/OFF, newest stable, missing review, stale policy, exact journal and no duplicate update");
// A reviewed compatible previous version can be rehearsed without schema restore.
const down=await invoke(39,makeIntent("rollback",releaseB.version));assert.equal(down.ok,true);assert.equal(applyCalls,2);
assert.equal(activeRelease.version,releaseB.version);

 // Confirmed synthetic health failure: rollback under the original durable lock.
 // Only this fixture supplies positive failure confirmation; an unavailable
 // readback below still cannot authorize rollback.
 const recovering={...adapter,
  async observe(q){const v=await adapter.observe(q);return {...v,evidence:{...v.evidence,activeHealthChecksPassed:activeRelease.version===releaseB.version}}},
  async readback(q){const v=await adapter.readback(q);return {...v,healthChecksPassed:activeRelease.version===releaseB.version,healthFailureConfirmed:activeRelease.version!==releaseB.version}}
 };
 const recovered=await invoke(45,makeIntent(),rehearsalEnv,recovering);
 assert.equal(recovered.ok,false);assert.equal(recovered.recovered,true);assert.equal(recovered.deployAllowed,false);
 assert.equal(activeRelease.version,releaseB.version);assert.equal(applyCalls,4);
 const link=sqlite.prepare("SELECT child_attempt_id FROM saas_stage_release_recovery_links WHERE parent_attempt_id=?").get(id(45));
 assert.ok(link);assert.equal(sqlite.prepare("SELECT outcome FROM saas_stage_release_attempt_results WHERE attempt_id=?").get(link.child_attempt_id).outcome,"verified");
 assert.equal(sqlite.prepare("SELECT outcome FROM saas_stage_release_attempt_results WHERE attempt_id=?").get(id(45)).outcome,"uncertain");
 assert.throws(()=>sqlite.exec("DELETE FROM saas_stage_release_recovery_links"));
 console.log("PASS synthetic confirmed failure auto rollback: exact known-good recovery, immutable linked journal, no replay, no live activation");

// Another process changing the observation before dispatch cancels safely.
let observations=0;
const drifting={...adapter,async observe(q){const v=await adapter.observe(q);if(++observations===2)v.observed.deploymentId=id(997);return v}};
assert.equal((await invoke(40,makeIntent(),rehearsalEnv,drifting)).ok,false);
assert.equal(applyCalls,4);
assert.equal(sqlite.prepare("SELECT outcome FROM saas_stage_release_attempt_results WHERE attempt_id=?").get(id(40)).outcome,"cancelled");
// Two concurrent requests cannot both dispatch. Unhealthy readback locks the
// tenant indefinitely; even a later rollback cannot replay uncertain writes.
readbackFails=true;
const same=makeIntent();
const competing=await Promise.all([invoke(41,same),invoke(42,same)]);
assert.ok(competing.every(r=>!r.ok&&r.deployAllowed===false));assert.equal(applyCalls,5);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_stage_release_attempt_results WHERE outcome='uncertain'").get().n,2);
assert.equal((await invoke(43,makeIntent("rollback",releaseB.version))).ok,false);
assert.equal(applyCalls,5);
assert.throws(()=>sqlite.exec("UPDATE saas_stage_release_attempts SET operation='rollback'"));
assert.throws(()=>sqlite.exec("DELETE FROM saas_stage_release_attempt_results"));
sqlite.exec(readFileSync(new URL("./schema.sql",import.meta.url),"utf8"));
assert.equal((await invoke(44,makeIntent("rollback",releaseB.version))).ok,false);
assert.equal(applyCalls,5);
console.log("PASS synthetic stage provider rehearsal: exact approval/catalog/policy and assignment, durable per-tenant lock, lost response readback, compatible rollback, stale dispatch cancellation, uncertain outcome blocks replay, immutable journal; no real provider");
// Read-only stage provider observation uses the existing verified assignment; never dispatches.
const providerEnv={...rehearsalEnv,RELEASE_CF_ACCOUNT_ID:"a".repeat(32),RELEASE_CF_READ_TOKEN:"fixture-read-token-only"};
const fixtureStorage=[
 {name:"DB",type:"d1",id:"11111111-1111-1111-1111-111111111111"},
 {name:"CACHE",type:"kv_namespace",namespace_id:"a".repeat(32)},
 ...["BACKUPS","BRAND_ASSETS","CUSTOMER_DOCUMENTS","MOBILE_APP_DOWNLOADS"].map((name,i)=>({name,type:"r2_bucket",bucket_name:"stage-fixture-b-"+i}))
];
for(const b of fixtureStorage){
 const [kind,resource]=b.type==="d1"?["d1",b.id]:b.type==="kv_namespace"?["kv",b.namespace_id]:["r2",b.bucket_name];
 sqlite.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES(?,?,'isp-b')").run(kind,resource);
}
let reportedBindings=[...fixtureStorage,{name:"KEY",type:"secret_text",text:"do-not-render"}];
let providerCalls=[],providerDrift=false,providerSplit=false;
const providerFetch=async(url,opt)=>{
 providerCalls.push(url);assert.ok(url.startsWith("https://api.cloudflare.com/client/v4/accounts/"+"a".repeat(32)+"/workers/scripts/"+featureTarget.worker+"/"));
 assert.equal(opt.method,"GET");assert.equal(opt.redirect,"error");
 const data=url.endsWith("/deployments")?{deployments:[{id:providerDrift&&providerCalls.length===3?id(998):id(90),versions:[{version_id:id(91),percentage:providerSplit?50:100}]}]}:{id:id(91),number:42,resources:{bindings:reportedBindings}};
 return new Response(JSON.stringify({success:true,result:data}));
};
let provider=await readStageProviderStatus(providerEnv,providerFetch);
assert.equal(provider.rows[0].number,42);assert.equal(provider.rows[0].tenantId,"isp-b");assert.equal(providerCalls.length,3);assert.ok(!JSON.stringify(provider).includes("do-not-render"));assert.equal(provider.rows[0].storageBindings,"matched");assert.ok(!JSON.stringify(provider).includes(fixtureStorage[0].id));

 // Exact provider-version mapping: reuse the pinned catalog key, never a
 // browser-selected artifact or provider version. Mapping is read-only.
 assert.equal(provider.rows[0].mappedRelease,null);
 const sortedAssignments=fixtureStorage.map(b=>[b.name,b.type,b.type==="d1"?b.id:b.type==="kv_namespace"?b.namespace_id:b.bucket_name]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 const storageFingerprint=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(sortedAssignments)))),b=>b.toString(16).padStart(2,"0")).join("");
 const mappingReceipt={product:"jupiterbd-erp-stage-version",schemaVersion:1,accountId:"a".repeat(32),tenantId:"isp-b",workerName:featureTarget.worker,providerVersionId:id(91),catalogDigest:featureCatalog,releaseVersion:featureRelease.version,sourceSha:featureRelease.sourceSha,artifactSha256:featureRelease.artifactSha256,storageFingerprint,issuedAt:catalogNow-10,expiresAt:catalogNow+600};
 async function mappingEnv(receipt,key=catalogKey.privateKey,tamper=false){
  const payload=new TextEncoder().encode(JSON.stringify(receipt));
  const sig=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,payload));if(tamper)sig[0]^=1;
  const path="provider-versions/"+featureTarget.worker+"/"+id(91);
  const objects={[path+".json"]:payload,[path+".sig"]:sig};
  return {...providerEnv,RELEASE_CATALOG:{get:async name=>objects[name]?{size:objects[name].length,arrayBuffer:async()=>objects[name].slice().buffer}:providerEnv.RELEASE_CATALOG.get(name)}};
 }
 providerCalls=[];
 const signedMapping=await mappingEnv(mappingReceipt);
 const mapped=await readStageProviderStatus(signedMapping,providerFetch);
 assert.equal(mapped.rows[0].mappedRelease,featureRelease.version);
 assert.equal(mapped.rows[0].storageBindings,"matched");
 assert.equal(providerCalls.length,3);
 assert.ok(!JSON.stringify(mapped).includes(storageFingerprint));
 const swapped=[...reportedBindings];swapped[2]={...swapped[2],bucket_name:reportedBindings[3].bucket_name};swapped[3]={...swapped[3],bucket_name:reportedBindings[2].bucket_name};
 const originals=reportedBindings;reportedBindings=swapped;providerCalls=[];
 const swappedResult=await readStageProviderStatus(signedMapping,providerFetch);assert.equal(swappedResult.rows[0].storageBindings,"matched");assert.equal(swappedResult.rows[0].mappedRelease,null);
 reportedBindings=originals;
 for(const change of [{accountId:"b".repeat(32)},{tenantId:"isp-a"},{workerName:"stage-other"},{providerVersionId:id(92)},{catalogDigest:"0".repeat(64)},{artifactSha256:"0".repeat(64)},{sourceSha:"0".repeat(40)},{storageFingerprint:"0".repeat(64)},{expiresAt:catalogNow-1},{extra:true}]){
  providerCalls=[];assert.equal((await readStageProviderStatus(await mappingEnv({...mappingReceipt,...change}),providerFetch)).rows[0].mappedRelease,null);
 }
 providerCalls=[];assert.equal((await readStageProviderStatus(await mappingEnv(mappingReceipt,otherKey.privateKey),providerFetch)).rows[0].mappedRelease,null);
 providerCalls=[];assert.equal((await readStageProviderStatus(await mappingEnv(mappingReceipt,catalogKey.privateKey,true),providerFetch)).rows[0].mappedRelease,null);
 console.log("PASS signed stage version mapping: exact account/tenant/worker/provider/catalog/artifact/storage, expiry, wrong key and tampered signature");

for(const bindings of [fixtureStorage.slice(1),[{...fixtureStorage[0],id:"other-tenant-db"},...fixtureStorage.slice(1)],[...fixtureStorage,{...fixtureStorage[0]}],[...fixtureStorage,{type:"service",name:"CROSS_TENANT",service:"isp-erp"}],[...fixtureStorage.slice(0,5),{...fixtureStorage[5],bucket_name:fixtureStorage[4].bucket_name}],[...fixtureStorage,{type:"d1",name:"EXTRA",id:"unknown"}]]){
 providerCalls=[];reportedBindings=bindings;const readback=await readStageProviderStatus(providerEnv,providerFetch);assert.equal(readback.rows[0].storageBindings,"unverified");assert.equal(providerCalls.length,3);
}
reportedBindings=[...fixtureStorage,{name:"KEY",type:"secret_text",text:"do-not-render"}];
providerCalls=[];providerDrift=true;assert.equal((await readStageProviderStatus(providerEnv,providerFetch)).rows[0].state,"unavailable");
providerDrift=false;providerCalls=[];providerSplit=true;assert.equal((await readStageProviderStatus(providerEnv,providerFetch)).rows[0].state,"unavailable");assert.equal(providerCalls.length,1);
providerCalls=[];assert.equal((await readStageProviderStatus({...providerEnv,RELEASE_PREVIEW_TARGETS:JSON.stringify([{worker:"isp-erp",origin:"https://isp-erp.example.test"}])},providerFetch)).configured,false);assert.equal(providerCalls.length,0);

 // A null origin is explicit read-only inventory, not a verified preview host.
 const privateWorker="stage-private-fixture",privateTenant="isp-private-fixture";
 sqlite.prepare("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'pending')").run(privateTenant,"Private inventory fixture");
 sqlite.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('worker',?,?)").run(privateWorker,privateTenant);
 const privateBindings=fixtureStorage.map(b=>b.type==="d1"?{...b,id:"99999999-9999-9999-9999-999999999999"}:b.type==="kv_namespace"?{...b,namespace_id:"9".repeat(32)}:{...b,bucket_name:privateWorker+"-"+b.name.toLowerCase().replaceAll("_","-")});
 for(const b of privateBindings)sqlite.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES(?,?,?)").run(b.type==="d1"?"d1":b.type==="kv_namespace"?"kv":"r2",b.id??b.namespace_id??b.bucket_name,privateTenant);
 let privateCalls=0;
 const privateFetch=async(url,opt)=>{privateCalls++;assert.equal(opt.method,"GET");assert.ok(url.includes("/workers/scripts/"+privateWorker+"/"));return new Response(JSON.stringify({success:true,result:url.endsWith("/deployments")?{deployments:[{id:id(980),versions:[{version_id:id(981),percentage:100}]}]}:{id:id(981),number:1,resources:{bindings:privateBindings}}}))};
 const privateEnv={...providerEnv,RELEASE_PREVIEW_TARGETS:JSON.stringify([{worker:privateWorker,origin:null}])};
 const inventory=await readStageProviderStatus(privateEnv,privateFetch);
 assert.equal(inventory.rows[0].domainVerified,false);assert.equal(inventory.rows[0].storageBindings,"matched");assert.equal(inventory.rows[0].mappedRelease,null);assert.equal(privateCalls,3);
 sqlite.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES(?,?,?)").run(privateWorker+".example.test",privateTenant,Date.now());
 assert.equal((await readStageProviderStatus(privateEnv,privateFetch)).rows[0].state,"unavailable");assert.equal(privateCalls,3);
 assert.equal((await readStageProviderStatus({...privateEnv,RELEASE_PREVIEW_TARGETS:JSON.stringify([{worker:"isp-erp",origin:null}])},privateFetch)).configured,false);
 console.log("PASS private inventory: no domain verification or signed preview claimed");

const historyPage=await (await call("/system-update",{},rehearsalEnv)).text();
assert.ok(historyPage.includes("Update / Rollback History"));assert.ok(historyPage.includes("uncertain"));assert.ok(historyPage.includes("auto-rolled-back"));assert.ok(historyPage.includes("Synthetic rehearsals only"));assert.ok(historyPage.includes("Provider read-only connection not configured."));
assert.equal((await call("/system-update",{},rehearsalEnv,{})).status,403);
console.log("PASS provider stage readback and history: scoped GET only, stale and split deployment denial, no secret rendering, Access guard");

 // Real transport interface exercised with signed synthetic data and mock HTTP.
 {
 const tenant="isp-transport",worker="stage-transport-fixture",host=worker+".example.test",account="a".repeat(32),oldVersion=id(601),newVersion=id(602),oldDeployment=id(603),newDeployment=id(604);
 sqlite.prepare("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'pending')").run(tenant,"Transport fixture");
 sqlite.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES(?,?,?)").run(host,tenant,Date.now());
 sqlite.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('worker',?,?)").run(worker,tenant);
 const bindings=[{name:"DB",type:"d1",id:"22222222-2222-2222-2222-222222222222"},{name:"CACHE",type:"kv_namespace",namespace_id:"b".repeat(32)},...["BACKUPS","BRAND_ASSETS","CUSTOMER_DOCUMENTS","MOBILE_APP_DOWNLOADS"].map((name,i)=>({name,type:"r2_bucket",bucket_name:worker+"-"+i}))];
 for(const b of bindings){const kind=b.type==="d1"?"d1":b.type==="kv_namespace"?"kv":"r2";sqlite.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES(?,?,?)").run(kind,b.id??b.namespace_id??b.bucket_name,tenant)}
 const enc=new TextEncoder(),hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
 const fp=await hash(enc.encode(JSON.stringify(bindings.map(b=>[b.name,b.type,b.id??b.namespace_id??b.bucket_name]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0))));
 const objects={};const sign=async(path,obj,key)=>{const bytes=enc.encode(JSON.stringify(obj));objects[path+".json"]=bytes;objects[path+".sig"]=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,bytes))};
 const instant=Math.floor(Date.now()/1000);
 for(const [vid,release] of [[oldVersion,releaseB],[newVersion,featureRelease]])await sign("provider-versions/"+worker+"/"+vid,{product:"jupiterbd-erp-stage-version",schemaVersion:1,accountId:account,tenantId:tenant,workerName:worker,providerVersionId:vid,catalogDigest:featureCatalog,releaseVersion:release.version,sourceSha:release.sourceSha,artifactSha256:release.artifactSha256,storageFingerprint:fp,issuedAt:instant-1,expiresAt:instant+180},catalogKey.privateKey);
 const transportEnv={...providerEnv,RELEASE_CF_STAGE_EXECUTION:"reserved-stage-only",RELEASE_CF_STAGE_WRITE_TOKEN:"fixture-stage-write-token",RELEASE_STAGE_EXECUTION_PUBLIC_JWK:JSON.stringify(await crypto.subtle.exportKey("jwk",otherKey.publicKey)),RELEASE_PREVIEW_TARGETS:JSON.stringify([featureTarget,{worker,origin:"https://"+host}]),RELEASE_CATALOG:{get:async name=>objects[name]?{size:objects[name].length,arrayBuffer:async()=>objects[name].slice().buffer}:changedPreview.e.RELEASE_CATALOG.get(name)}};
 const review=sqlite.prepare("SELECT revision,receipt_digest,decision FROM saas_feature_preview_reviews WHERE catalog_digest=? AND version=? ORDER BY revision DESC LIMIT 1").get(featureCatalog,featureRelease.version);assert.equal(review.decision,"approved");
 const evidence={bindingOwnershipVerified:true,backupVerified:true,targetHealthChecksPassed:true,recoveryControllerHealthy:true,artifactBytesVerified:true,credentialIsolationVerified:true,exclusiveWriterVerified:true,activeHealthChecksPassed:true,activeKnownGood:true,targetKnownGood:false,proofDigest:"9".repeat(64)};
 const reserve=async n=>{const attemptId=id(n),revision=policyState().revision,actor="fixture-transport";
 sqlite.prepare("INSERT INTO saas_stage_release_attempts(attempt_id,tenant_id,worker_name,operation,expected_deployment_id,target_worker_version_id,target_version,artifact_sha256,binding_fingerprint,catalog_digest,policy_revision,preview_revision,preview_digest,actor_subject,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(attemptId,tenant,worker,"update",oldDeployment,newVersion,featureRelease.version,featureRelease.artifactSha256,fp,featureCatalog,revision,review.revision,review.receipt_digest,actor,instant);
 const permit={product:"jupiterbd-erp-stage-dispatch",schemaVersion:1,accountId:account,attemptId,tenantId:tenant,workerName:worker,operation:"update",trigger:"automatic",expectedDeploymentId:oldDeployment,activeProviderVersionId:oldVersion,targetProviderVersionId:newVersion,artifactSha256:featureRelease.artifactSha256,bindingFingerprint:fp,catalogDigest:featureCatalog,policyRevision:revision,previewRevision:review.revision,previewDigest:review.receipt_digest,actorSubject:actor,businessSchemaVersion:2,evidence,issuedAt:instant-1,expiresAt:instant+120};await sign("dispatch-permits/"+attemptId,permit,otherKey.privateKey);return permit;};
 let deployed=false,posts=0,gets=0,pauseAt=0,wrongStorage=false,message=null;
 const request=async(url,opt)=>{
 assert.ok(url.startsWith("https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/scripts/"+worker+"/"));assert.equal(opt.redirect,"error");
 if(opt.method==="POST"){posts++;assert.equal(opt.headers.Authorization,"Bearer "+transportEnv.RELEASE_CF_STAGE_WRITE_TOKEN);const b=JSON.parse(opt.body);assert.deepEqual(b.versions,[{version_id:newVersion,percentage:100}]);message=b.annotations["workers/message"];deployed=true;throw Error("fixture lost provider reply after dispatch")}
 assert.equal(opt.method,"GET");assert.equal(opt.headers.Authorization,"Bearer "+transportEnv.RELEASE_CF_READ_TOKEN);
 if(url.endsWith("/deployments")){if(++gets===pauseAt)assert.equal((await policyPost(policyForm(policyState().revision,0,1))).status,303);return new Response(JSON.stringify({success:true,result:{deployments:[{id:deployed?newDeployment:oldDeployment,versions:[{version_id:deployed?newVersion:oldVersion,percentage:100}],annotations:{"workers/message":message}}]}}))}
 const vid=url.split("/").at(-1);return new Response(JSON.stringify({success:true,result:{id:vid,resources:{bindings:wrongStorage&&vid===newVersion?[{...bindings[0],id:"foreign-d1"},...bindings.slice(1)]:bindings}}}));};
 const dispatch=(permit,e=transportEnv)=>executeReservedCloudflareStageDeployment(e,{attemptId:permit.attemptId},request,instant);
 const first=await reserve(605);
 assert.equal((await dispatch(first,{...transportEnv,RELEASE_CF_STAGE_EXECUTION:undefined})).reason,"stage-provider-execution-disabled");
 assert.equal((await dispatch(first,{...transportEnv,RELEASE_STAGE_EXECUTION_PUBLIC_JWK:pinnedJwk})).reason,"independent-execution-key-required");
 await sign("dispatch-permits/"+first.attemptId,{...first,tenantId:"isp-a"},otherKey.privateKey);assert.equal((await dispatch(first)).reason,"dispatch-permit-mismatch");
 await sign("dispatch-permits/"+first.attemptId,first,otherKey.privateKey);
 wrongStorage=true;assert.equal((await dispatch(first)).reason,"stage-storage-unverified");wrongStorage=false;
 gets=0;pauseAt=3;const stopped=await dispatch(first);assert.equal(stopped.reason,"stage-dispatch-reconciliation-required");assert.equal(stopped.claimed,true);assert.equal(posts,0);
 sqlite.prepare("INSERT INTO saas_stage_release_attempt_results(attempt_id,outcome,observed_deployment_id,recorded_at) VALUES(?,'cancelled',NULL,?)").run(first.attemptId,instant);
 assert.equal((await policyPost(policyForm(policyState().revision,1,1))).status,303);pauseAt=0;gets=0;
 const second=await reserve(606);const applied=await dispatch(second);
 assert.equal(applied.ok,true);assert.equal(applied.providerDeploymentVerified,true);assert.equal(applied.healthVerified,false);assert.equal(applied.deployAllowed,false);assert.equal(posts,1);
 assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_stage_provider_dispatches WHERE attempt_id=?").get(second.attemptId).n,1);
 assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_stage_release_attempt_results WHERE attempt_id=?").get(second.attemptId).n,0);
 assert.equal((await dispatch(second)).reason,"stage-reservation-unavailable");assert.equal(posts,1);
 assert.throws(()=>sqlite.prepare("DELETE FROM saas_stage_provider_dispatches WHERE attempt_id=?").run(second.attemptId));
 console.log("PASS reserved Cloudflare provider transport: independent signed permit, storage identity, pause after claim, exactly one POST, lost response readback and no health claim");
 }

// M1 protected lifecycle: actual Worker and isolated SQLite, never public activation.
{
 const future=m=>new Date(Math.ceil(Date.now()/60000)*60000+m*60000).toISOString().slice(0,16)+"Z";
 const post=(v,h={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"})=>call("/demos",{method:"POST",headers:h,body:new URLSearchParams(v)});
 assert.equal((await call("/demos",{},env,{})).status,403);
 assert.equal((await post({action:"generate",expires_at:future(60)},{"Content-Type":"application/x-www-form-urlencoded"})).status,403);
 for(const expires_at of ["2026-02-30T01:00Z",future(-5),future(91*1440)])assert.equal((await post({action:"generate",expires_at})).status,400);
 assert.equal((await post({action:"generate",expires_at:future(60),tenant_id:"isp-a"})).status,400);
 assert.equal((await post({action:"generate",expires_at:future(60)})).status,303);
 const row=sqlite.prepare("SELECT * FROM saas_demo_revisions").get(),demo_id=row.demo_id;
 assert.equal(row.revision,1);assert.equal(row.actor_subject,"access-email:master@example.test");
 assert.equal((await post({action:"extend",demo_id,revision:"1",expires_at:future(30)})).status,409);
 assert.equal((await post({action:"extend",demo_id,revision:"1",expires_at:future(120)})).status,303);
 assert.equal((await post({action:"revoke",demo_id,revision:"1"})).status,409);
 assert.equal((await post({action:"revoke",demo_id,revision:"2"})).status,303);
 assert.equal((await post({action:"extend",demo_id,revision:"3",expires_at:future(180)})).status,409);
 assert.throws(()=>sqlite.prepare("UPDATE saas_demo_revisions SET action='generate' WHERE demo_id=?").run(demo_id));
 assert.throws(()=>sqlite.prepare("DELETE FROM saas_demo_revisions WHERE demo_id=?").run(demo_id));
 assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_demo_revisions").get().n,3);
 const page=await call("/demos");assert.equal(page.status,200);assert.equal(page.headers.get("Cache-Control"),"private, no-store");assert.ok((await page.text()).includes("revoked"));
 assert.equal((await call("/demos?after=invalid")).status,400);
 assert.equal((await call("/demos",{method:"DELETE"})).status,405);
 assert.equal((await worker.fetch(new Request("https://demo.example.test/"+demo_id),env,ctx)).status,403);
 console.log("PASS protected demo configuration lifecycle, immutable revisions, no public activation");
}

sqlite.close();
console.log("PASS isolated Master Admin: Access audience/email, origin, bounded setup, rollback, duplicate denial, pending-only, registry display");
