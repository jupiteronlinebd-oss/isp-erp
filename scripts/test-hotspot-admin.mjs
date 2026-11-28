import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import vm from "node:vm";
const require=createRequire(import.meta.url),ts=require("typescript");
const migration=process.env.HOTSPOT_TEST_MIGRATION||"migrations/2026-11-28_hotspot_access.sql";
const sqlite=new DatabaseSync(":memory:");
sqlite.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,archived_at TEXT);
CREATE TABLE payments(id INTEGER PRIMARY KEY);
CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
INSERT INTO nms_connection_tenant VALUES(1,'test-a');
INSERT INTO erp_mikrotik_routers VALUES(1,'Router A',1),(2,'Inactive',0);
INSERT INTO packages VALUES(1,1),(2,2);
INSERT INTO customers VALUES(1,1,NULL),(2,1,'2025-01-01');`);
sqlite.exec(readFileSync(migration,"utf8"));
sqlite.exec(readFileSync("migrations/2026-11-28_hotspot_observations.sql","utf8"));
const DB={
 prepare(sql){
  return {bind(...args){return {
    first:()=>sqlite.prepare(sql).get(...args)||null,
    all:()=>({results:sqlite.prepare(sql).all(...args)}),
    run:()=>({meta:{changes:sqlite.prepare(sql).run(...args).changes}})
  };}};
 },
 batch(statements){
  sqlite.exec("BEGIN");
  try{const result=statements.map(s=>s.run());sqlite.exec("COMMIT");return result;}
  catch(error){sqlite.exec("ROLLBACK");throw error;}
 }
};
const env={DB};
let role="admin",tenant="test-a",dropPermission="",routerReads=0,routerAvailable=true;
const modules={
 "../lib/auth.server":{
  getStaffSession:async()=>role?{staffId:1,role}:null,
  hasPermission:(_s,p)=>p!==dropPermission,
  isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin
 },
 "../lib/customer-connection.server":{linkedCustomerRouter:async()=>({router_id:1})},
 "../../workers/lib/gateway-credential-vault":{readGatewayTenant:async()=>tenant},
 "../../workers/lib/hotspot-lifecycle":{validHotspotDeviceLimit:n=>Number.isInteger(n)&&n>=1&&n<=32,listHotspotProfiles:async(ctx,routerId)=>{
  ++routerReads;assert.equal(ctx.tenantId,"test-a");assert.equal(routerId,1);
  return routerAvailable?{profiles:["One device","সিঙ্গেল"]}:{profiles:[],error:"ROUTER_UNAVAILABLE"};
 }}
};
const exports={};
const route="app/routes/api.hotspot-settings.ts", source=readFileSync(route,"utf8");
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
 {exports,require:path=>{assert.ok(modules[path],path);return modules[path];},Response,URL,crypto,TextDecoder});
const origin="https://erp.example.test",same={Origin:origin,"Content-Type":"application/json"};
const req=async(fn,url,init={})=>{
 const result=await fn({request:new Request(origin+"/api/hotspot-settings"+url,init),context:{cloudflare:{env}}});
 assert.equal(result.headers.get("Cache-Control"),"private, no-store");
 return [result.status,await result.json()];
};
const get=(target,id)=>req(exports.loader,"?target="+target+(id?"&id="+id:""));
const post=(params,headers=same)=>req(exports.action,"",{method:"POST",headers,body:JSON.stringify(params)});
const router={target:"router",id:1,revision:0,enabled:true,server:"Hotspot A",routerIdentity:"Known Device",pool:"restricted",expiredProfile:"late",redirect:true};
role="staff";assert.equal((await get("router",1))[0],403);assert.equal((await post(router))[0],403);
role=null;assert.equal((await post(router))[0],401);role="admin";
dropPermission="network.mikrotik.manage";assert.equal((await post(router))[0],403);dropPermission="";
assert.equal((await post(router,{...same,Origin:"https://other.invalid"}))[0],403);
assert.equal((await post({...router,server:"a".repeat(6000)}))[0],413);
assert.deepEqual((await get("routers"))[1].state,[{id:1,name:"Router A"}]);
assert.equal((await get("router",2))[0],404);assert.equal((await get("customer",2))[0],404);
assert.equal((await post({...router,routerIdentity:""}))[0],400);
assert.equal((await post({...router,pool:""}))[0],400);
assert.equal((await post({...router,tenant_id:"test-b"}))[0],200);
assert.equal(routerReads,0); assert.equal(sqlite.prepare("SELECT tenant_id FROM hotspot_router_policies").get().tenant_id,"test-a");
assert.match((await post({...router,revision:1}))[1].message,/draft.*No portal/);
assert.equal((await post(router))[0],409);
assert.equal((await get("profiles",1))[0],405);
assert.deepEqual((await post({target:"profiles",id:1}))[1].state,["One device","সিঙ্গেল"]);
routerAvailable=false;assert.equal((await post({target:"profiles",id:1}))[0],503);routerAvailable=true;
const pack={target:"package",id:1,revision:0,enabled:true,profile:"One device"};
assert.equal((await post({...pack,profile:"Forged"}))[0],409);
assert.equal((await post({...pack,id:2}))[0],409);
assert.equal((await post(pack))[0],200);
const client={target:"customer",id:1,revision:0,enabled:true};
assert.equal((await post(client))[0],200); assert.equal((await get("customer",1))[1].state.status,"disabled");
const key=sqlite.prepare("SELECT ownership_key FROM hotspot_customer_access").get().ownership_key;
sqlite.exec("UPDATE hotspot_customer_access SET lease_until=unixepoch()+100");
assert.equal((await post({...client,revision:1,enabled:false}))[0],409);
sqlite.exec("UPDATE hotspot_customer_access SET lease_until=0");
assert.equal((await post({...client,revision:1,enabled:false}))[0],200);
assert.equal(sqlite.prepare("SELECT ownership_key FROM hotspot_customer_access").get().ownership_key,key);
sqlite.exec("UPDATE hotspot_customer_access SET router_id=1,managed_server_name='Hotspot A',hotspot_username='client-a'");
assert.equal((await post({...router,revision:2,routerIdentity:"Other Device"}))[0],409);
tenant="test-b"; assert.equal((await get("customer",1))[0],404); assert.equal((await post(pack))[0],404);
assert.equal((await post(router))[0],404);assert.equal((await get("routers"))[1].state.length,0);
assert.equal(sqlite.prepare("SELECT count(*) count FROM erp_audit_logs").get().count,5);
assert.equal(sqlite.prepare("SELECT count(*) count FROM customers").get().count,2);
for(const path of ["app/routes/api.hotspot-settings.ts","app/components/HotspotSettings.tsx","app/components/NetworkWorkspace.tsx","app/routes/configuration.$type.tsx","app/routes/customers.$customerId.tsx"]){
 const contents=readFileSync(path,"utf8"), ast=ts.createSourceFile(path,contents,ts.ScriptTarget.Latest,true);
 assert.deepEqual(ast.parseDiagnostics,[],path+" syntax");
}
console.log("PASS: Hotspot admin tenant/RBAC/CSRF, read-only profile refresh, forged profiles, atomic audit, revision/lease, no legacy writes");
