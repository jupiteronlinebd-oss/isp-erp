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
sqlite.close();
console.log("PASS isolated Master Admin: Access audience/email, origin, bounded setup, rollback, duplicate denial, pending-only, registry display");
