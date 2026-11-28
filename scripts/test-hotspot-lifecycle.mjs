import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const migration=readFileSync("migrations/2026-11-28_hotspot_access.sql","utf8");
function fixtures(){
 const local=new DatabaseSync(":memory:");
 local.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,pppoe_secret_ciphertext TEXT,package_id INTEGER,status TEXT,billing_status TEXT,protocol_type TEXT,is_vip INTEGER,expire_date TEXT,archived_at TEXT,mikrotik_router_id INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,host TEXT,port INTEGER,username TEXT,password_ciphertext TEXT,connection_mode TEXT,branch_id INTEGER,pop_id INTEGER,timeout_seconds INTEGER);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,desired_state TEXT);
 CREATE TABLE customer_mikrotik_service_desired(customer_id INTEGER PRIMARY KEY,desired_enabled INTEGER);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,status TEXT,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,payment_status TEXT,approved_at TEXT);
 CREATE TABLE payment_settlements(payment_id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,status TEXT,verified_at TEXT,verification_source TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 INSERT INTO customers VALUES(10,'member-10','cipher-a',4,'active','active','pppoe',0,'2026-12-01',NULL,7);
 INSERT INTO packages VALUES(4,1),(5,1);
 INSERT INTO erp_mikrotik_routers VALUES(7,1,'fixture.invalid',3412,'synthetic','cipher','api_ssl',NULL,NULL,10);
 INSERT INTO invoices VALUES(1,10,'paid',NULL),(2,10,'partial',NULL);
 INSERT INTO payments VALUES(11,1,10,'completed','2026-12-01T10:00:00Z'),(12,1,10,'completed','2026-12-01T10:00:00Z'),(13,2,10,'completed','2026-12-01T10:00:00Z'),(14,1,20,'completed','2026-12-01T10:00:00Z');
 INSERT INTO payment_settlements VALUES(11,1,10,'auto_settled','2026-12-01T10:00:00Z','provider-server-verify:fixture'),
 (12,1,10,'manual_settled',NULL,'staff'),(13,2,10,'auto_settled','2026-12-01T10:00:00Z','provider-server-verify:fixture'),(14,1,10,'auto_settled','2026-12-01T10:00:00Z','provider-server-verify:fixture');`);
 local.exec(migration);
 local.exec(migration);
 local.exec(readFileSync('migrations/2026-11-28_hotspot_observations.sql','utf8'));
 local.exec(`INSERT INTO hotspot_package_policies(tenant_id,package_id,allow_free_hotspot,hotspot_profile_name,revision) VALUES('tenant-a',4,1,'one-only',1),('tenant-a',5,0,NULL,1),('tenant-b',4,1,'tenant-b-own',1);
 INSERT INTO hotspot_router_policies(tenant_id,router_id,allow_local_hotspot,hotspot_server_name,hotspot_router_identity)
 VALUES('tenant-a',7,1,'portal-subscribers','fixture-router');
 INSERT INTO hotspot_customer_access(tenant_id,customer_id,hotspot_enabled,ownership_key) VALUES('tenant-a',10,1,'${crypto.randomUUID()}');`);
 const prepare=sql=>{
   let values=[];
   const wrapper={
     bind(...args){values=args;return wrapper;},
     first(){return local.prepare(sql).get(...values)??null;},
     all(){return {results:local.prepare(sql).all(...values)};},
     run(){return {meta:local.prepare(sql).run(...values)};},
   };
   return wrapper;
 };
 const db={prepare,async batch(statements){
   local.exec("BEGIN");
   try{const result=statements.map(statement=>statement.run());local.exec("COMMIT");return result;}
   catch(error){local.exec("ROLLBACK");throw error;}
 }};
 return {local,db};
}

const exported={};
const mod={
 "../../app/lib/customer-grace":{
  customerGraceSql:"(SELECT value FROM settings WHERE key='billing.customer_grace_until.'||c.id)",
  validCalendarDate(s){const now=Date.parse(s+"T00:00:00Z");return /^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(now)&&new Date(now).toISOString().slice(0,10)===s;},
 },
 "../../app/lib/customer-connection.server":{linkedCustomerRouter:async(db,id)=>db.prepare(`
   SELECT r.id AS router_id FROM customers c JOIN erp_mikrotik_routers r ON c.mikrotik_router_id=r.id
   WHERE c.id=? AND c.archived_at IS NULL AND r.is_active=1`).bind(id).first()},
 "../../app/lib/hrm-attendance-reconcile.server":{readHrmTimeZone:async()=>"Asia/Dhaka"},
 "../../app/lib/hrm-punch-state":{hrmWorkDate:(value,timeZone)=>new Intl.DateTimeFormat("sv-SE",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).format(value)},
 "../../app/lib/mikrotik-cascade.server":{
  modesFor:async()=>[],
  routerFor:async(db,id)=>db.prepare("SELECT * FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(id).first(),
  withRest:async()=>{throw Error("Mock fixture uses native, never live REST");},
 },
 "../../app/lib/pppoe-secret.server":{decryptPppoeSecret:async(cipher,key)=>{assert.equal(key,"mock-key");return "mock-only:"+cipher;}},
};
const input=readFileSync("workers/lib/hotspot-lifecycle.ts","utf8");
const out=ts.transpileModule(input,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
runInNewContext(out.outputText,{exports:exported,require:path=>{assert.ok(Object.hasOwn(mod,path),path);return mod[path];},Date,Array,crypto,TextEncoder,URLSearchParams});
const {reconcileHotspotCustomer,listHotspotProfiles,enqueueVerifiedHotspotSettlement,runDueHotspotReconcile}=exported;

function fakeRouter(){
 const router={identity:"fixture-router",radius:"false",shared:"1",users:[],sessions:[],writes:[],onWrite:null};
 const server={".id":"*A",name:"portal-subscribers",profile:"portal-config",disabled:"false",invalid:"false"};
 const list=(rows,lookup)=>rows.filter(row=>Object.entries(lookup).every(([key,value])=>value===row[key])).map(row=>({...row}));
 router.transport=async(id,work)=>{
   assert.equal(id,7);
   return work(async(words)=>{
    const path=words[0],queries=Object.fromEntries(words.slice(1).filter(w=>w.startsWith("?")).map(w=>w.slice(1).split("=")));
    const values=Object.fromEntries(words.slice(1).filter(w=>w.startsWith("=")).map(w=>w.slice(1).split("=")));
    if(path==="/system/identity/print")return [{name:router.identity}];
    if(path==="/ip/hotspot/print")return list([server],queries);
    if(path==="/ip/hotspot/profile/print")return list([{".id":"*B",name:"portal-config","use-radius":router.radius}],queries);
    if(path==="/ip/hotspot/user/profile/print")return list([{".id":"*C",name:"one-only","shared-users":router.shared}],queries);
    if(path==="/ip/hotspot/user/print")return list(router.users,queries);
    if(path==="/ip/hotspot/active/print"){router.onReadActive?.();return list(router.sessions,queries);}
    assert.ok(exported.nativeHotspotCommandPaths.includes(path));
    router.writes.push([path,values]);
    if(path.endsWith("/add"))router.users.push({".id":"*D",...values});
    if(path.endsWith("/set"))Object.assign(router.users.find(row=>row[".id"]===values[".id"]),values);
    if(path.endsWith("/remove"))router.sessions=router.sessions.filter(row=>row[".id"]!==values[".id"]);
    if(router.onWrite)router.onWrite(path);
    return [];
   });
 };
 return router;
}

const {local,db}=fixtures(), device=fakeRouter(), ctx={DB:db,tenantId:"tenant-a",PPPOE_ENCRYPTION_KEY:"mock-key"};
const state=()=>local.prepare("SELECT * FROM hotspot_customer_access WHERE tenant_id='tenant-a'").get();
const run=(time,context=ctx)=>reconcileHotspotCustomer(context,10,device.transport,new Date(time));
const before="2026-12-01T17:59:59Z", after="2026-12-01T18:00:00Z";
assert.equal(exported.activeHotspotRecheckSeconds({expire_date:"2026-12-01"},new Date(before),"2026-12-01","Asia/Dhaka"),1);
assert.equal(exported.activeHotspotRecheckSeconds({expire_date:"2026-12-01",grace_until:"2026-12-02"},new Date(before),"2026-12-01","Asia/Dhaka"),3600);
assert.equal(exported.activeHotspotRecheckSeconds({expire_date:"2026-11-01"},new Date("2026-11-02T04:59:59Z"),"2026-11-01","America/New_York"),1);
assert.equal((await listHotspotProfiles(ctx,7,device.transport)).profiles.join(","),"one-only");
assert.equal((await listHotspotProfiles({...ctx,tenantId:"tenant-b"},7,device.transport)).profiles.length,0);
assert.equal((await run(before,{...ctx,tenantId:"tenant-b"})).state,"skipped");
device.identity="wrong-router";
assert.equal((await run(before)).error,"HOTSPOT_ROUTER_IDENTITY_MISMATCH");
assert.equal(device.writes.length,0);
device.identity="fixture-router";
device.radius="true";
assert.equal((await run(before)).error,"HOTSPOT_RADIUS_ADAPTER_UNVERIFIED");
assert.equal(device.writes.length,0);
device.radius="false";
device.shared="2";
assert.equal((await listHotspotProfiles(ctx,7,device.transport,2)).profiles.join(","),"one-only");
assert.equal((await run(before)).error,"HOTSPOT_PROFILE_SHARED_USERS_MISMATCH");
assert.equal(device.writes.length,0);
device.shared="1";
device.users.push({".id":"*E",name:"member-10",comment:"not-erp-managed",server:"portal-subscribers",disabled:"no"});
assert.equal((await run(before)).error,"HOTSPOT_ACCOUNT_CONFLICT");
assert.equal(device.writes.length,0);
assert.equal(state().router_id,null,"Validation failure before a write must not bind an account");
device.users=[];
assert.equal((await run(before)).state,"active");
assert.equal(state().hotspot_status,"active");
assert.equal(device.writes.length,1);
assert.equal(device.users[0].password,"mock-only:cipher-a");
assert.match(state().password_fingerprint,/^[a-f\d]{64}$/);
assert.ok(!JSON.stringify(state()).includes("cipher-a"));
assert.equal((await run(before)).state,"active");
assert.equal(device.writes.length,1);
device.sessions=[{".id":"*1",user:"member-10",server:"portal-subscribers"},
 {".id":"*2",user:"member-10",server:"unrelated"},{".id":"*3",user:"unrelated",server:"portal-subscribers"}];
assert.equal((await run(after)).state,"expired");
assert.equal(state().hotspot_status,"expired");
assert.deepEqual(device.sessions.map(row=>row[".id"]),["*2","*3"]);
assert.equal(device.writes.length,3);
assert.equal(await enqueueVerifiedHotspotSettlement(ctx,12),false);
assert.equal(await enqueueVerifiedHotspotSettlement(ctx,13),false);
assert.equal(await enqueueVerifiedHotspotSettlement(ctx,14),false);
assert.equal(await enqueueVerifiedHotspotSettlement({...ctx,tenantId:"tenant-b"},11),false);
assert.equal(await enqueueVerifiedHotspotSettlement(ctx,11),true);
assert.equal(await enqueueVerifiedHotspotSettlement(ctx,11),false);
assert.ok(state().next_check_at<=local.prepare("SELECT unixepoch() AS now").get().now);
assert.equal((await runDueHotspotReconcile(ctx,device.transport,new Date(after))).reconciled,1);
assert.equal(state().hotspot_status,"expired","A paid invoice alone cannot extend service");
assert.equal((await reconcileHotspotCustomer(ctx,10,device.transport,new Date(after),true)).state,"skipped","A stale selected row must not be claimed after another run reschedules it");
local.exec("UPDATE customers SET expire_date='2026-12-30'; INSERT INTO customer_connection_control VALUES(10,'off');");
assert.equal((await runDueHotspotReconcile(ctx,device.transport,new Date(after))).reconciled,1);
assert.equal(state().hotspot_status,"disabled");
assert.equal(device.users[0].disabled,"yes","Explicit OFF remains authoritative");
local.exec("UPDATE customer_connection_control SET desired_state='on';");
assert.equal((await run(after)).state,"active");
assert.equal(device.users[0].disabled,"no");
local.exec("UPDATE hotspot_package_policies SET max_hotspot_devices=2 WHERE tenant_id='tenant-a' AND package_id=4");
device.shared="2";
assert.equal((await run(after)).state,"active");
assert.ok(!device.writes.some(([path])=>path.includes("/profile/set")));
local.exec("UPDATE customers SET pppoe_secret_ciphertext='cipher-b';");
device.onWrite=()=>{throw Error("Synthetic uncertain router reply; never log raw passwords");};
assert.equal((await run(after)).error,"HOTSPOT_ROUTER_UNCONFIRMED");
const previousFingerprint=state().password_fingerprint;
device.onWrite=null;
assert.equal((await run(after)).state,"active");
assert.notEqual(state().password_fingerprint,previousFingerprint);
assert.equal(device.users[0].password,"mock-only:cipher-b");
local.exec("UPDATE hotspot_customer_access SET hotspot_enabled=0");
device.onReadActive=()=>local.exec("UPDATE hotspot_customer_access SET revision=revision+1;");
device.sessions.push({".id":"*8",user:"member-10",server:"portal-subscribers"});
assert.equal((await run(after)).error,"HOTSPOT_CONFIGURATION_CHANGED");
assert.ok(device.sessions.some(row=>row[".id"]==="*8"),"Changed authorization must fence the active-session removal");
assert.equal(state().hotspot_status,"active","No partial operation is reported as verified");
local.exec("DELETE FROM packages WHERE id=5");
assert.equal(local.prepare("SELECT count(*) AS n FROM hotspot_package_policies WHERE package_id=5").get().n,0);
assert.equal(local.prepare("SELECT count(*) AS n FROM customers").get().n,1);
assert.equal(local.prepare("SELECT count(*) AS n FROM payments").get().n,4);
assert.equal(local.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,4);
console.log("PASS: real SQLite migration/settlement/isolation; simulated transport, expiry/renewal, ownership, write fencing, read-back, and existing records retained");
