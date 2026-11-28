import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {runInThisContext} from "node:vm";
import ts from "typescript";

const code=readFileSync(new URL("../app/lib/public-bill-lookup.server.ts",import.meta.url),"utf8");
const transpiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const exports={};
const requires={
 "./auth.server":{isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin},
 "./client-auth.server":{getClientSession:async(_,r)=>r.headers.get("Cookie")==="verified-a"?{customerId:1}:null},
 "../../workers/lib/gateway-credential-vault":{readGatewayTenant:async db=>(await db.prepare("SELECT tenant_id FROM nms_connection_tenant WHERE singleton=1").first())?.tenant_id},
 "./ui-settings.server":{published:async()=>({revision:1,config:{branding:{companyName:"Fixture ISP",logoMode:"hidden",helpline:"01700000000"}}})},
 "./customer-grace":{customerGraceSql:"(SELECT value FROM settings WHERE key='billing.customer_grace_until.' || c.id)"},
 "./hrm-attendance-reconcile.server":{readHrmTimeZone:async()=> "Asia/Dhaka"},
};
runInThisContext("(function(require,exports){"+transpiled+"\n})")(p=>{assert.ok(requires[p],p);return requires[p];},exports);
const {servePublicBillLookup,savePublicBillSettings,readPublicBillSettings,resolvePublicBillTenant}=exports;
const db=new DatabaseSync(":memory:");
db.exec(`
 CREATE TABLE nms_connection_tenant(singleton INTEGER,tenant_id TEXT);
 INSERT INTO nms_connection_tenant VALUES(1,'isp-a');
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,speed_mbps INTEGER);
 INSERT INTO packages VALUES(7,'Fiber',50);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,pppoe_username TEXT,username TEXT,phone TEXT,package_id INTEGER,status TEXT,expire_date TEXT,monthly_bill INTEGER,address TEXT,archived_at TEXT,is_vip INTEGER DEFAULT 0);
 CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT);
 INSERT INTO customers VALUES(1,'Owner','A-1','login-a','alt-a','+8801712345678',7,'active','2026-11-30',600,'Private address',NULL,0),
 (2,'Other Owner','A-2','login-b','alt-b','01812345678',7,'active',NULL,999,'Other address',NULL,0);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,status TEXT,amount REAL,billing_period TEXT,issue_date TEXT,archived_at TEXT);
 INSERT INTO invoices VALUES(10,1,'overdue',600,'2026-11','2026-11-01',NULL),(11,1,'partial',600,'2026-12','2026-12-01',NULL),
 (12,1,'cancelled',10000,'2026-12','2026-12-01',NULL),(13,1,'unpaid',9000,'2026-12','2026-12-01','2026-12-01'),
 (14,2,'unpaid',999,'2026-12','2026-12-01',NULL),(15,1,'unpaid',5000,'2027-01','2027-01-01',NULL);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_date TEXT,payment_status TEXT);
 INSERT INTO payments VALUES(1,10,1,400,0,'2026-11-09','completed'),(2,11,1,100,50,'2026-12-01','completed'),
  (3,11,1,800,0,'2026-12-01','pending'),(4,11,2,999,0,'2026-12-01','completed');
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
`);
const m=readFileSync(new URL("../migrations/2026-11-28_public_bill_lookup.sql",import.meta.url),"utf8");db.exec(m);db.exec(m);
class Statement{
 constructor(sql,params=[]){this.sql=sql;this.params=params;}
 bind(...v){return new Statement(this.sql,v);}
 async first(){return db.prepare(this.sql).get(...this.params)??null;}
 runSync(){
  const stmt=db.prepare(this.sql);
  if(/\bRETURNING\b/i.test(this.sql))return {results:stmt.all(...this.params)};
  return {results:[],meta:stmt.run(...this.params)};
 }
}
const D1={prepare:s=>new Statement(s),async batch(items){db.exec("BEGIN");try{const results=items.map(s=>s.runSync());db.exec("COMMIT");return results;}catch(e){db.exec("ROLLBACK");throw e;}}};
const origin="https://billing.example.test",slug="isp-a-portal",proof=JSON.stringify(["isp-a",origin]);
const env={DB:D1,CACHE:{async get(){return proof;}},PUBLIC_BILL_RATE_HMAC_KEY:"a".repeat(64)};
const form=(rev,enabled=true)=>{
 const f=new FormData();
 for(const [k,v] of Object.entries({bill_portal_slug:slug,bill_portal_company:"Fixture ISP",bill_portal_phone:"01700000000",bill_portal_rev:String(rev),...(enabled?{bill_portal_enabled:"on"}:{})}))f.set(k,v);
 return f;
};
const admin=new Request(origin+"/settings/payments");
assert.deepEqual(await readPublicBillSettings(env,admin),{ready:true,settings:null});
assert.equal((await savePublicBillSettings(env,admin,form(0),7)).ok,true);
assert.equal((await savePublicBillSettings(env,admin,form(0),7)).status,409);
assert.equal(db.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
const now=Date.parse("2026-11-30T18:10:00Z");
const req=(body,options={})=>new Request((options.host||origin)+"/api/v1/public/"+slug+"/lookup-bill",{method:options.method||"POST",headers:{
 "Content-Type":"application/json","CF-Connecting-IP":options.ip||"192.0.2.15",Cookie:options.cookie??"verified-a",Origin:options.requestOrigin||options.host||origin,
},body:options.method==="GET"?undefined:JSON.stringify(body)});
const lookup=(body,options={},tenant=slug,date=now,e=env)=>servePublicBillLookup(req(body,options),e,tenant,date);
const mine={kind:"mine"};
assert.equal(await resolvePublicBillTenant(env,admin,"isp-b"),null);
assert.equal((await lookup(mine,{host:"https://other.example.test"})).status,404);
assert.equal((await lookup(mine,{requestOrigin:"https://other.example.test"})).status,403);
assert.equal((await lookup(mine,{method:"GET"})).status,405);
assert.equal((await lookup(mine,{},"isp-b")).status,404);
assert.equal((await lookup(mine,{},slug,now,{...env,CACHE:{get:async()=>JSON.stringify(["isp-b",origin])}})).status,404);
for(const id of ["A-1","not-found","A-2"]) assert.deepEqual(await (await lookup({kind:"code",identifier:id},{cookie:""})).json(),{status:"verification_required"});
assert.deepEqual(await (await lookup({query:"A-2"},{cookie:""})).json(),{status:"verification_required"});
assert.deepEqual(await (await lookup({query:"A-2"})).json(),{status:"no_match"});
for(const body of [mine,{query:"01712345678"},{kind:"username",identifier:"LOGIN-A"},{kind:"code",identifier:"a-1"},{kind:"mobile",identifier:"01712-345678"}]){
 const r=await lookup(body);assert.equal(r.status,200);assert.match(r.headers.get("Cache-Control"),/no-store/);const raw=await r.text();
 assert.doesNotMatch(raw,/1712345678|Private address|Other|01812345678/);
 const out=JSON.parse(raw);assert.equal(out.status,"verified");
 assert.equal(out.bill.connectionStatus,"Expired");assert.equal(out.bill.maskedMobile,"017****678");
 assert.equal(out.bill.previousDue,200);assert.equal(out.bill.discount,50);assert.equal(out.bill.totalPayable,650);
 assert.deepEqual(out.bill.paymentHistory,{count:2,totalPaid:500});assert.equal(out.payPath,null);
}
db.prepare("INSERT INTO settings VALUES('billing.customer_grace_until.1','2026-12-01')").run();
assert.equal((await (await lookup(mine)).json()).bill.connectionStatus,"Active");
db.prepare("DELETE FROM settings").run();
db.prepare("UPDATE customers SET is_vip=1 WHERE id=1").run();
assert.equal((await (await lookup(mine)).json()).bill.connectionStatus,"Active");
db.prepare("UPDATE customers SET is_vip=0 WHERE id=1").run();
assert.deepEqual(await (await lookup({kind:"code",identifier:"A-2"})).json(),{status:"no_match"});
assert.equal((await lookup({kind:"username",identifier:"x".repeat(2000)})).status,400);
const attempts=await Promise.all(Array.from({length:50},()=>lookup(mine,{cookie:"",ip:"192.0.2.16"})));
assert.equal(attempts.filter(r=>r.status===200).length,30);
assert.equal(attempts.filter(r=>r.status===429).length,20);
assert.equal((await lookup(mine,{cookie:"",ip:"192.0.2.16"},slug,now+60_000)).status,200);
assert.equal((await savePublicBillSettings(env,admin,form(1,false),7)).ok,true);
assert.equal((await lookup(mine)).status,404);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,2);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payments").get().n,4);
assert.ok(!db.prepare("SELECT bucket FROM public_bill_lookup_limits").all().some(b=>b.bucket.includes("192.0.2")));
console.log("PASS: tenant/host and session boundaries, server masking, Dhaka month, invoice math, atomic rate limit, non-destructive settings");
const {readFileSync:source}=await import("node:fs");
const gateway=source(new URL("../workers/app.ts",import.meta.url),"utf8");
const routeMap=source(new URL("../app/routes.ts",import.meta.url),"utf8");
const shell=source(new URL("../app/root.tsx",import.meta.url),"utf8");
const settlement=source(new URL("../app/lib/payment-settlement.server.ts",import.meta.url),"utf8");
assert.match(routeMap,/route\("pay\/:tenantSlug", "routes\/public-bill-lookup\.tsx"\)/);
assert.match(routeMap,/route\("api\/hotspot-settings", "routes\/api\.hotspot-settings\.ts"\)/);
assert.ok(gateway.indexOf("await tenantStageGate(")<gateway.indexOf("await servePublicBillLookup("));
assert.match(gateway,/if\(billLookup\)return securityHeaders\(await servePublicBillLookup\(request,env as PublicBillEnv,billLookup\[1\]\),true\)/);
assert.match(gateway,/privateReferrer\?"no-referrer"/);
assert.ok(shell.indexOf('brand:null,popLabels:noPopLabels')<shell.indexOf('await published(runtime.DB'));
assert.match(gateway,/if\(hotspotTenant\) ctx\.waitUntil/);
assert.match(gateway,/tenantId!==hotspotTenant/);
assert.match(gateway,/connection_mode='api_ssl'/);
assert.match(gateway,/nativeHotspotCommandPaths\.includes\(words\[0\]\)/);
assert.ok(settlement.indexOf("await db.batch(statements)")<settlement.indexOf("await enqueueVerifiedHotspotSettlement("));
assert.match(settlement,/startsWith\("provider-server-verify:"\)/);
console.log("PASS: route dispatch keeps staging gate, public shell and verified-settlement/runtime fences");
