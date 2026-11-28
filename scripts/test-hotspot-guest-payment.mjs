import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import ts from "typescript";
const local=new DatabaseSync(":memory:");
local.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 INSERT INTO nms_connection_tenant VALUES(1,'a');
 CREATE TABLE packages(id INTEGER PRIMARY KEY);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,archived_at TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,status TEXT,amount REAL,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,payment_status TEXT,approved_at TEXT,amount REAL,discount_amount REAL,advance_amount REAL);
 CREATE TABLE payment_settlements(payment_id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,status TEXT,verified_at TEXT,verification_source TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE public_bill_portal_settings(tenant_id,tenant_slug,revision,enabled);
 INSERT INTO public_bill_portal_settings VALUES('a','isp-a',1,1);
 INSERT INTO erp_mikrotik_routers VALUES(3,1),(4,1);
 INSERT INTO customers VALUES(1,NULL),(2,NULL);
 INSERT INTO invoices VALUES(9,1,'paid',19.50,NULL),(10,2,'paid',19.50,NULL);
 INSERT INTO payments VALUES(11,9,1,'completed','y',19.50,0,0),(12,9,1,'completed','y',19.50,0,0),
 (13,9,2,'completed','y',19.50,0,0),(14,9,1,'completed','y',19.25,0,0),(15,10,2,'completed','y',19.50,0,0);
 INSERT INTO payment_settlements VALUES(11,9,1,'auto_settled','y','provider-server-verify:synthetic'),(12,9,1,'manual_settled','y','staff'),
 (13,9,2,'auto_settled','y','provider-server-verify:synthetic'),(14,9,1,'auto_settled','y','provider-server-verify:synthetic'),
 (15,10,2,'auto_settled','y','provider-server-verify:synthetic');`);
for(const file of ["access","observations","guest_offers"])local.exec(readFileSync("migrations/2026-11-28_hotspot_"+file+".sql","utf8"));
local.exec(`INSERT INTO hotspot_router_policies(tenant_id,router_id) VALUES('a',3),('b',4);
 INSERT INTO hotspot_guest_offers(id,tenant_id,router_id,package_name,hotspot_profile_name,duration_minutes,price_minor)
 VALUES(1,'a',3,'Short','profile-a',120,1950),(2,'b',4,'Another','profile-b',120,1950);
 INSERT INTO hotspot_guest_orders(id,tenant_id,offer_id,router_id,customer_id,invoice_id,quoted_price_minor,quoted_duration_minutes,quoted_profile_name)
 VALUES(1,'a',1,3,1,9,1950,120,'profile-a'),(2,'b',2,4,2,10,1950,120,'profile-b');`);
assert.throws(()=>local.exec("UPDATE hotspot_guest_orders SET offer_id=2 WHERE id=1"));
assert.throws(()=>local.exec("UPDATE hotspot_guest_orders SET status='active' WHERE id=1"));
const db={prepare(s){return {bind(...values){return {run:()=>({meta:local.prepare(s).run(...values)}),all:()=>({results:local.prepare(s).all(...values)})}}};},
 async batch(input){local.exec("BEGIN");try{const result=input.map(x=>x.run());local.exec("COMMIT");return result;}catch(e){local.exec("ROLLBACK");throw e;}}};
const exp={};
runInNewContext(ts.transpileModule(readFileSync("workers/lib/hotspot-guest-payment.ts","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,
 {exports:exp,require:()=>({readGatewayTenant:async()=> "a"})});
const accept=id=>exp.recordGuestHotspotVerifiedPayment(db,id);
for(const bad of [0,-11,12,13,14,15,"bogus","11"])assert.equal(await accept(bad),false);
assert.equal(await accept(11),true);
assert.equal(await accept(11),false);
const state=local.prepare("SELECT * FROM hotspot_guest_orders ORDER BY id").all();
assert.equal(state[0].status,"payment_verified");
assert.equal(state[0].started_at,null);
assert.equal(state[0].expires_at,null);
assert.equal(state[1].status,"pending_payment");
assert.equal(local.prepare("SELECT COUNT(*) n FROM erp_audit_logs").get().n,1);
assert.equal(local.prepare("SELECT COUNT(*) n FROM payments").get().n,5);
console.log("PASS: tenant-bound guest offers, immutable quote price, verified payment boundary, replay and no activation");

local.exec("UPDATE hotspot_guest_offers SET enabled=1; UPDATE hotspot_router_policies SET allow_local_hotspot=1,hotspot_server_name='fixture',hotspot_router_identity='fixture'");
const publicModule={};
runInNewContext(ts.transpileModule(readFileSync("app/lib/public-guest-hotspot.server.ts","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,
 {exports:publicModule,Response,require:()=>({resolvePublicBillTenant:async(_env,req,slug)=>slug==="isp-a"&&new URL(req.url).hostname==="a.example.test"?
  {tenantId:"a",slug,companyName:"Fixture",revision:1}:null})});
const url="https://a.example.test/api/v1/public/isp-a/hotspot-packages";
const get=(slug="isp-a",hostUrl=url,method="GET")=>publicModule.servePublicGuestPackages(new Request(hostUrl,{method}),{DB:db},slug);
const reply=await get();
const list=await reply.json();
assert.equal(list.checkoutEnabled,false);
assert.equal(list.offers.length,1);
assert.equal(list.offers[0].packageName,"Short");
assert.equal(list.offers[0].priceMinor,1950);
assert.equal(list.offers[0].hotspot_profile_name,undefined);
assert.match(reply.headers.get("Cache-Control"),/no-store/);
assert.equal((await get("isp-b")).status,404);
assert.equal((await get("isp-a",url.replace("a.example","b.example"))).status,404);
assert.equal((await get("isp-a",url,"POST")).status,405);
assert.equal(await (await get("isp-a",url,"HEAD")).text(),"");
local.exec("UPDATE public_bill_portal_settings SET revision=2 WHERE tenant_id='a'");
assert.equal((await (await get()).json()).offers.length,0);
console.log("PASS: public guest catalog filters by tenant and router, exposes no private profile or buy action");
