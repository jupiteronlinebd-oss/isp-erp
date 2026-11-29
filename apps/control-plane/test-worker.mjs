import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import worker from "./worker.mjs";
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


 // Commercial catalog tests use existing registry and authenticated Master Admin.
const catalogEnv={...env,PLATFORM_CATALOG_TENANT_ID:"isp-b"};
const commercial=(path="/saas",options={},e=catalogEnv,c=ctx)=>call(path,options,e,c);
const commercialSave=(values,e=catalogEnv,c=ctx,requestOrigin=origin)=>commercial("/saas",{method:"POST",headers:{Origin:requestOrigin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(values)},e,c);
const draft={intent:"branding",revision:"0",platform_name:"Fixture platform",light_logo:"/assets/light",dark_logo:"",favicon:"",primary_color:"#123456",secondary_color:"#abcdef",primary_domain:"fixture.example.test",wildcard_suffix:"*.fixture.example.test"};
assert.equal((await commercial("/saas",{},env)).status,503);
assert.equal((await commercial("/saas",{},catalogEnv,{})).status,403);
assert.equal((await commercialSave(draft,catalogEnv,ctx,"https://other.example.test")).status,403);
assert.equal((await commercialSave({...draft,primary_domain:"bad..test"})).status,400);
assert.equal((await commercialSave({...draft,light_logo:"javascript:alert(1)"})).status,400);
assert.equal((await commercialSave(draft)).status,303);
assert.equal((await commercialSave(draft)).status,409);
assert.equal(sqlite.prepare("SELECT wildcard_suffix FROM platform_branding_settings WHERE tenant_id='isp-b'").get().wildcard_suffix,"fixture.example.test");
assert.equal(sqlite.prepare("SELECT count(*) n FROM platform_branding_settings WHERE tenant_id='isp-a'").get().n,0);
const service={intent:"service",revision:"0",service_id:"sample",name_en:"<Sample>",name_bn:"নমুনা",icon:"",description_en:"",description_bn:"",feature:"billing",enabled:"1"};
assert.equal((await commercialSave({...service,feature:"nonexistent"})).status,400);
assert.equal((await commercialSave(service)).status,303);
assert.equal((await commercialSave({...service,revision:"1",name_en:"Changed"})).status,303);
assert.equal((await commercialSave({...service,revision:"1",name_en:"Stale"})).status,409);
assert.equal(sqlite.prepare("SELECT name_en FROM saas_services WHERE tenant_id='isp-b' AND service_id='sample'").get().name_en,"Changed");
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_services WHERE tenant_id='isp-a'").get().n,0);
const plan={intent:"plan",revision:"0",service_id:"sample",plan_id:"tier",name_en:"Tier",name_bn:"স্তর",billing_cycle:"monthly",currency:"BDT",price_minor:"10000",client_limit:"",trial_days:"7",enabled:"1"};
assert.equal((await commercialSave({...plan,price_minor:"0.1"})).status,400);
assert.equal((await commercialSave({...plan,service_id:"missing"})).status,409);
assert.equal((await commercialSave(plan)).status,303);
assert.equal(sqlite.prepare("SELECT price_minor FROM saas_service_plans WHERE tenant_id='isp-b' AND plan_id='tier'").get().price_minor,10000);
assert.equal((await commercialSave({...plan,revision:"1",price_minor:"20000"})).status,303);
const html=await (await commercial("/saas?service=sample")).text();
assert.ok(html.includes("Plan &amp; pricing manager")&&html.includes("20000"));
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_subscriptions").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_invoices").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_domains WHERE verified_at_ms IS NOT NULL").get().n,0);
sqlite.exec("CREATE TRIGGER fixture_catalog_failure BEFORE INSERT ON saas_control_audit WHEN NEW.action='saas.service.save_attempt' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await commercialSave({...service,revision:"2",name_en:"Rollback"})).status,409);
assert.equal(sqlite.prepare("SELECT name_en FROM saas_services WHERE tenant_id='isp-b' AND service_id='sample'").get().name_en,"Changed");
console.log("PASS commercial catalog: configured issuer, Access and CSRF, immutable draft revisions, scoped catalog, CAS, pricing, audit rollback and no activation");

sqlite.close();
console.log("PASS isolated Master Admin: Access audience/email, origin, bounded setup, rollback, duplicate denial, pending-only, registry display");
