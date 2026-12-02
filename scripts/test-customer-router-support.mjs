import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {resolve,dirname} from "node:path";
import {runInNewContext} from "node:vm";
import ts from "typescript";

let networkCalls=0;
function load(path){
  const exports={};
  const code=ts.transpileModule(readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  runInNewContext(code,{exports,Response,Request,URL,Date,TextEncoder,TextDecoder,Uint8Array,crypto:globalThis.crypto,setTimeout,clearTimeout,
    fetch(){networkCalls++;throw Error("Live network access is forbidden in this suite");},
    require:name=>{
      if(name.endsWith("auth.server"))return {
        getStaffSession:async(env,req)=>{
          const id=Number(req.headers.get("X-Test-Staff")),s=env.DB.sql.prepare("SELECT * FROM staff WHERE id=? AND is_active=1").get(id);
          return s?{staffId:id,name:s.name,email:s.email,role:s.role,permissions:env.DB.permission(id,s.role)}:null;
        },
        currentStaffPermissions:async(db,id,role)=>db.permission(id,role),
        hasPermission:(s,p)=>s.permissions.includes("*")||s.permissions.includes(p),
        isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin
      };
      if(name.endsWith("installation-identity.server"))return {installationTenant:async env=>env.TENANT};
      if(name.endsWith("online-client-monitoring.server"))return {loadClientNetworkObservations:async(_db,ids)=>({observations:new Map(ids.map(id=>[id,{ip_state:"live",live_pppoe_ip:"192.0.2.10"}]))})};
      if(name.endsWith("nms-ingest-body.server.mjs"))return {readNmsIngestBody:async r=>{try{return {ok:true,body:await r.json()};}catch{return {ok:false};}}};
      return load(resolve(dirname(path),name+".ts"));
    }},{filename:path});return exports;
}
const api=load("app/lib/customer-router-support.server.ts");
const NODE="11111111-1111-4111-a111-111111111111",NODE2="22222222-2222-4222-a222-222222222222",KEY="a".repeat(64);
function fixture(){
  const sql=new DatabaseSync(":memory:");sql.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name,email,role,is_active);
    CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled,revoked_after_ms);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key);CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active);
    CREATE TABLE role_permissions(role_id,permission_id,allowed);CREATE TABLE staff_role_assignments(staff_id,role_id);
    CREATE TABLE hrm_staff_permission_overrides(staff_id,permission_id,allowed);
    INSERT INTO permissions VALUES(1,'network.manage');INSERT INTO roles VALUES(1,1);INSERT INTO role_permissions VALUES(1,1,1);INSERT INTO staff_role_assignments VALUES(3,1);
    CREATE TABLE branches(id INTEGER PRIMARY KEY,name,status); CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,name,status);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER); CREATE VIEW enterprise_staff_scopes AS SELECT * FROM staff_branch_scopes;
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,username TEXT,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
    CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id INTEGER REFERENCES customers(id),device_type TEXT,brand TEXT,model TEXT,serial_number TEXT,firmware_version TEXT,status TEXT,router_id INTEGER);
    CREATE INDEX fixture_customer_device ON customer_network_devices(customer_id,status);
    CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id,action,module,entity_type,entity_id,after_json);
    CREATE TABLE network_router_ping_samples(router_id,received_at);CREATE TABLE network_traffic_samples(router_id,received_at);
    CREATE TABLE network_router_link_events(router_id,received_at);CREATE TABLE network_accounting_events(router_id,received_at);
    INSERT INTO staff VALUES(1,'Owner','owner@example.invalid','super_admin',1),(2,'Scoped Admin','admin@example.invalid','admin',1),(3,'Technician','tech@example.invalid','technician',1),(4,'Reader','reader@example.invalid','viewer',1);
    INSERT INTO staff_branch_scopes VALUES(2,1,10),(3,1,10),(4,1,10);
    INSERT INTO branches VALUES(1,'North','active'),(2,'South','active');INSERT INTO pops VALUES(10,1,'POP A','active'),(20,2,'POP B','active');
    INSERT INTO erp_mikrotik_routers VALUES(101,1,10,1),(202,2,20,1);INSERT INTO packages VALUES(1,101),(2,202);
    INSERT INTO customers VALUES(1,'Alice','C1','alice',1,101,NULL),(2,'Bob','C2','bob',2,202,NULL);
    INSERT INTO customer_network_devices VALUES(11,1,'wifi_router','TP-Link','Fixture','SERIAL-A','fixture','unknown',101),(22,2,'wifi_router','Tenda','Fixture','SERIAL-B','fixture','unknown',202);`);
  sql.exec(readFileSync("migrations/2026-12-09-collector-host-control.sql","utf8"));
  const migration=readFileSync("migrations/2026-12-02-customer-router-support.sql","utf8");sql.exec(migration);sql.exec(migration);
  sql.prepare("INSERT INTO collector_hosts(tenant_id,id,name,pop_id,enrollment_until,token_hash,created_by) VALUES('fixture',?,'Node A',10,0,?,1),('fixture',?,'Node B',20,0,?,1)").run(NODE,KEY,NODE2,"b".repeat(64));
  const permissions=new Map([[3,["network.view","network.manage"]],[4,["network.view"]]]);
  const timings=[];
  const db={sql,timings,permission(id,role){return ["admin","super_admin"].includes(role)?["*"]:(permissions.get(id)||[]);},prepare(query){
    const stmt=sql.prepare(query);let args=[];
    const timed=fn=>{const start=performance.now();try{return fn();}finally{timings.push({ms:performance.now()-start,query:query.replace(/\s+/g," ").slice(0,150)});}};
    return {bind(...v){args=v;return this;},first(){return Promise.resolve(timed(()=>stmt.get(...args))??null);},all(){return Promise.resolve({results:timed(()=>stmt.all(...args))});},run(){if(db.beforeRun){const h=db.beforeRun;db.beforeRun=null;h(query);}return Promise.resolve({meta:timed(()=>stmt.run(...args))});},_run(){return {meta:timed(()=>stmt.run(...args))};}};
  },async batch(statements){if(db.beforeBatch){const h=db.beforeBatch;db.beforeBatch=null;h();}sql.exec("BEGIN IMMEDIATE");try{const result=statements.map(s=>s._run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
  return {sql,permissions,env:{DB:db,TENANT:"fixture",NID_ENCRYPTION_KEY:"c".repeat(64)}};
}
function request(op,id=1,method="POST",query=""){
  return new Request("https://erp.fixture.invalid/api/customer-router-support"+query,{method,headers:{"Origin":"https://erp.fixture.invalid","X-Test-Staff":String(id),"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(op)}:{})});
}
const post=async(f,b,id=1)=>await (await api.customerRouterSupportPost(f.env,request(b,id))).json();
const get=async(f,id=1,query="")=>await (await api.customerRouterSupportGet(f.env,request(null,id,"GET",query))).json();
const rejected=(p,status)=>assert.rejects(p,e=>e instanceof Response&&e.status===status);
const scope={tenant:"fixture",nodeId:NODE,popId:10,tokenHash:KEY};
const settings={op:"save-settings",enabled:true,concurrency:2,batch_size:25,job_ttl_seconds:600,batch_window_seconds:3600};
async function configure(f){
  await post(f,settings);
  const connector=await post(f,{op:"save-connector",name:"Local ACS",node_id:NODE,acs_url:"http://127.0.0.1:7557",username:"fixture-user",password:"fixture-secret",enabled:true});
  await post(f,{op:"save-profile",inventory_id:11,connector_id:connector.id,acs_device_id:"fixture-cpe-a",expected_serial:"SERIAL-A",expected_manufacturer:"TP-Link",enabled:true,ssid_path:"Device.WiFi.SSID.1.SSID",password_path:"Device.WiFi.AccessPoint.1.Security.KeyPassphrase"});
  return connector.id;
}
const preview=async(f,op="cpe-inspect",extra={},staff=1)=>post(f,{op:"preview",operation:op,selection:{mode:"selected",inventory_ids:[11]},...extra},staff);
const enqueue=async(f,p,staff=1)=>post(f,{op:"enqueue",preview_id:p.preview.id,confirmed_count:p.preview.count},staff);
const claim=async(f,s=scope)=>await (await api.claimCpeSupportJob(f.env,s,{capability:"genieacs-v1"})).json();
async function inspect(f){
  const p=await preview(f),q=await enqueue(f,p),j=(await claim(f)).job;
  assert.ok(j);await api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease});
  const receipt={id:j.id,lease:j.lease,ok:true,evidence:{state:"verified",serial:"SERIAL-A",manufacturer:"TP-LINK TECHNOLOGIES CO., LTD.",product_class:"fixture",firmware:"fixture",last_inform:new Date().toISOString(),uptime:1000,capabilities:{reboot:true,wifi:true},wifi:{ssid_path:j.cpe.wifi.ssid_path,password_path:j.cpe.wifi.password_path,ssid_writable:true,password_writable:true}}};
  await api.ackCpeSupportJob(f.env,scope,receipt);return {p,q,j,receipt};
}

let passed=0;async function test(name,fn){if(process.env.CPE_SCALE_ONLY==="1"&&!name.startsWith("10,000"))return;await fn();passed++;console.log("PASS",name);}
await test("migration repeats without replacing data; feature defaults OFF",async()=>{const f=fixture();assert.equal((await get(f)).enabled,false);assert.equal(f.sql.prepare("SELECT count(*) n FROM customers").get().n,2);});
await test("authentication, network permissions and scoped-admin configuration boundaries",async()=>{const f=fixture();await rejected(get(f,999),401);await rejected(post(f,settings,2),403);await rejected(post(f,settings,3),403);await configure(f);assert.equal((await get(f,2)).rows.length,1);assert.equal((await get(f,3)).rows.length,1);assert.equal((await get(f,4)).canManage,false);await rejected(preview(f,"cpe-inspect",{},4),403);});
await test("tenant is server-derived and origin is checked",async()=>{const f=fixture();await configure(f);await rejected(post(f,{op:"preview",tenant_id:"other"}),400);await rejected(api.customerRouterSupportPost(f.env,new Request("https://erp.fixture.invalid/api/customer-router-support",{method:"POST",headers:{Origin:"https://other.invalid"},body:"{}"})),403);});
await test("configuration credentials encrypted, omitted from loaders and bound to node/tenant",async()=>{const f=fixture();const id=await configure(f);const stored=f.sql.prepare("SELECT * FROM customer_router_support_connectors").get();assert.ok(!stored.credentials_ciphertext.includes("fixture-secret"));const view=await get(f);assert.ok(!JSON.stringify(view).includes("fixture-secret"));assert.equal(view.connectors[0].id,id);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;assert.equal(j.cpe.acs.password,"fixture-secret");const bad={...scope,tenant:"other"};await rejected(claim(f,bad),403);});
await test("credential and endpoint validation align with the executor",async()=>{const f=fixture();await post(f,settings);for(const bad of [{username:"",password:"x"},{username:"u:x",password:"x"},{username:"u",password:""},{username:"u",password:"x\tx"}])await rejected(post(f,{op:"save-connector",name:"bad",node_id:NODE,acs_url:"http://127.0.0.1:7557",enabled:true,...bad}),400);await rejected(post(f,{op:"save-connector",name:"bad",node_id:NODE,acs_url:"http://localhost:7557",username:"u",password:"p",enabled:true}),400);});
await test("profile rejects cross-POP node, unsupported brand and inventory serial mismatch",async()=>{const f=fixture();const id=await configure(f),body={op:"save-profile",inventory_id:22,connector_id:id,acs_device_id:"b",expected_serial:"SERIAL-B",expected_manufacturer:"Tenda",enabled:true};await rejected(post(f,body),403);await rejected(post(f,{...body,inventory_id:11,expected_manufacturer:"Netgear"}),400);await rejected(post(f,{...body,inventory_id:11,expected_serial:"wrong",expected_manufacturer:"TP-Link"}),409);});
await test("write controls unavailable until explicit read-only Check verifies identity/capabilities",async()=>{const f=fixture();await configure(f);assert.equal((await preview(f,"cpe-reboot")).preview.count,0);await inspect(f);assert.equal((await preview(f,"cpe-reboot")).preview.count,1);assert.equal((await get(f)).rows[0].profile.capability_current,true);});
await test("preview is immutable and enqueue uses exact confirmed count",async()=>{const f=fixture();await configure(f);const p=await preview(f);assert.throws(()=>f.sql.exec("UPDATE customer_router_support_targets SET customer_id=2"),/immutable/);await rejected(post(f,{op:"enqueue",preview_id:p.preview.id,confirmed_count:2}),409);});
await test("duplicate enqueue creates one canonical action; conflicting previews do not double reboot",async()=>{const f=fixture();await configure(f);const a=await preview(f),b=await preview(f);await enqueue(f,a);await enqueue(f,a);assert.equal(f.sql.prepare("SELECT count(*) n FROM collector_host_actions").get().n,1);await rejected(enqueue(f,b),409);});
await test("expired preview and changed profile invalidate snapshot before enqueue",async()=>{const f=fixture();await configure(f);const a=await preview(f);f.sql.prepare("UPDATE customer_router_support_batches SET preview_expires_ms=0 WHERE id=?").run(a.preview.id);await rejected(enqueue(f,a),409);const b=await preview(f);f.sql.exec("UPDATE customer_router_support_profiles SET revision=revision+1");await rejected(enqueue(f,b),409);});
await test("Branch All expands server-side beyond visible page and preserves scoped permissions",async()=>{const f=fixture();await configure(f);const list=await get(f,2,"?page_size=10");assert.equal(list.total,1);const p=await preview(f,"cpe-inspect",{selection:{mode:"all"}},2);assert.equal(p.preview.total,1);assert.equal(p.preview.count,1);await rejected(preview(f,"cpe-inspect",{selection:{mode:"branch",branch_id:2}},2),404);});
await test("single inventory targeting does not silently select another CPE for that customer",async()=>{const f=fixture();await configure(f);f.sql.exec("INSERT INTO customer_network_devices VALUES(12,1,'wifi_router','TP-Link','Other','SERIAL-X','f','unknown',101)");const p=await preview(f);assert.equal(p.preview.total,1);assert.equal(p.preview.count,1);});
await test("ambiguous upstream assignment fails closed",async()=>{const f=fixture();await configure(f);f.sql.exec("INSERT INTO customer_network_devices VALUES(12,1,'wifi_router','TP-Link','Other','SERIAL-X','f','unknown',202)");await rejected(preview(f),404);});
await test("queue expiry differs from bounded execution lease",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);const before=f.sql.prepare("SELECT expires_ms FROM collector_host_actions").get().expires_ms;const j=(await claim(f)).job;assert.ok(before-j.expires_ms>2500000);assert.ok(j.expires_ms-Date.now()<=600000);});
await test("claim rechecks current staff permissions and scope",async()=>{const f=fixture();await configure(f);const p=await preview(f,"cpe-inspect",{},3);await enqueue(f,p,3);f.permissions.set(3,["network.view"]);assert.equal((await claim(f)).job,null);assert.match(f.sql.prepare("SELECT result FROM collector_host_actions").get().result,/authorization/);});
await test("scoped admin loses queued access when branch assignment changes",async()=>{const f=fixture();await configure(f);const p=await preview(f,"cpe-inspect",{},2);await enqueue(f,p,2);f.sql.exec("UPDATE staff_branch_scopes SET branch_id=2,pop_id=20 WHERE staff_id=2");assert.equal((await claim(f)).job,null);});
await test("preflight rejects profile revision changes after lease",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;f.sql.exec("UPDATE customer_router_support_profiles SET revision=revision+1");await rejected(api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease}),409);});
await test("atomic claim guard rejects scope change between eligibility read and UPDATE",async()=>{const f=fixture();await configure(f);const p=await preview(f,"cpe-inspect",{},2);await enqueue(f,p,2);f.env.DB.beforeBatch=()=>{f.env.DB.beforeBatch=()=>f.sql.exec("UPDATE staff_branch_scopes SET branch_id=2,pop_id=20 WHERE staff_id=2");};assert.equal((await claim(f)).job,null);assert.equal(f.sql.prepare("SELECT count(*) n FROM collector_host_actions WHERE status='claimed'").get().n,0);});
await test("atomic preflight guard rejects actor revocation between read and UPDATE",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;f.env.DB.beforeRun=()=>f.sql.exec("INSERT INTO hrm_staff_account_controls VALUES(1,0,0)");await rejected(api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease}),409);});
await test("feature OFF cancels pending work and denies preflight for claimed work",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;await post(f,{...settings,enabled:false});await rejected(api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease}),409);assert.equal((await claim(f)).job,null);});
await test("wrong node, wrong lease and mismatched receipt identity are rejected",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;await api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease});const b={id:j.id,lease:j.lease,ok:true,evidence:{state:"verified",serial:"wrong",manufacturer:"TP-Link",last_inform:new Date().toISOString(),capabilities:{reboot:true,wifi:false}}};await rejected(api.ackCpeSupportJob(f.env,scope,b),409);await rejected(api.ackCpeSupportJob(f.env,{tenant:"fixture",nodeId:NODE2,popId:20,tokenHash:"b".repeat(64)},b),409);await rejected(api.ackCpeSupportJob(f.env,scope,{...b,lease:crypto.randomUUID()}),409);});
await test("ACK is idempotent and does not overwrite prior evidence",async()=>{const f=fixture();await configure(f);const {receipt}=await inspect(f);await api.ackCpeSupportJob(f.env,scope,receipt);await rejected(api.ackCpeSupportJob(f.env,scope,{...receipt,evidence:{...receipt.evidence,uptime:999}}),409);assert.equal(f.sql.prepare("SELECT status FROM collector_host_actions").get().status,"passed");});
await test("failed new Check invalidates previous verified capabilities",async()=>{const f=fixture();await configure(f);await inspect(f);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;await api.ackCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease,ok:false,evidence:{state:"failed"}});assert.equal((await get(f)).rows[0].profile.capability_current,false);assert.equal((await preview(f,"cpe-reboot")).preview.count,0);});
await test("late Check receipt preserves observation age and cannot revive stale readiness",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;await api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease});const old=Date.now()-2*86400000;f.sql.prepare("UPDATE customer_router_support_tasks SET authorized_ms=? WHERE action_id=?").run(old,j.id);f.sql.prepare("UPDATE collector_host_actions SET expires_ms=0 WHERE id=?").run(j.id);await api.reconcileCpeSupportJobs(f.env,"fixture");await api.ackCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease,ok:true,evidence:{state:"verified",serial:"SERIAL-A",manufacturer:"TP-Link",last_inform:new Date(old+1000).toISOString(),capabilities:{reboot:true,wifi:false}}});assert.equal((await get(f)).rows[0].profile.capability_current,false);});
await test("accepted-but-unverified reboot is not marked completed",async()=>{const f=fixture();await configure(f);await inspect(f);const p=await preview(f,"cpe-reboot");await enqueue(f,p);const j=(await claim(f)).job;await api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease});await api.ackCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease,ok:true,evidence:{state:"acknowledged",serial:"SERIAL-A",manufacturer:"TP-Link",last_inform:new Date().toISOString()}});assert.equal(f.sql.prepare("SELECT result_state FROM customer_router_support_tasks WHERE action_id=?").get(j.id).result_state,"acknowledged");assert.equal(f.sql.prepare("SELECT status FROM collector_host_actions WHERE id=?").get(j.id).status,"failed");});
await test("verified reboot needs observed uptime reset and newer Inform",async()=>{const f=fixture();await configure(f);await inspect(f);const p=await preview(f,"cpe-reboot");await enqueue(f,p);const j=(await claim(f)).job;await api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease});const receipt={id:j.id,lease:j.lease,ok:true,evidence:{state:"verified",serial:"SERIAL-A",manufacturer:"TP-Link",last_inform:new Date().toISOString()}};await rejected(api.ackCpeSupportJob(f.env,scope,receipt),409);receipt.evidence.uptime=5;receipt.evidence.uptime_before=1000;receipt.evidence.last_inform_before=new Date(Date.now()-1000).toISOString();await api.ackCpeSupportJob(f.env,scope,receipt);});
await test("late exact-lease receipt records outcome after expiry without granting a new write",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);const j=(await claim(f)).job;await api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease});f.sql.prepare("UPDATE collector_host_actions SET expires_ms=0 WHERE id=?").run(j.id);await api.reconcileCpeSupportJobs(f.env,"fixture");await rejected(api.authorizeCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease}),409);await api.ackCpeSupportJob(f.env,scope,{id:j.id,lease:j.lease,ok:false,evidence:{state:"uncertain"}});assert.equal(f.sql.prepare("SELECT result_state FROM customer_router_support_tasks WHERE action_id=?").get(j.id).result_state,"uncertain");});
await test("Wi-Fi desired settings stay encrypted and are cleared on cancellation",async()=>{const f=fixture();await configure(f);await inspect(f);const p=await preview(f,"cpe-wifi",{wifi:{ssid:"Fixture WiFi",password:"Distinct-secret-123"}});const row=f.sql.prepare("SELECT desired_ciphertext FROM customer_router_support_batches WHERE id=?").get(p.preview.id);assert.ok(row.desired_ciphertext&&!row.desired_ciphertext.includes("Distinct-secret-123"));await enqueue(f,p);await post(f,{op:"cancel",batch_id:p.preview.id});assert.equal(f.sql.prepare("SELECT desired_ciphertext FROM customer_router_support_batches WHERE id=?").get(p.preview.id).desired_ciphertext,null);assert.equal((await claim(f)).job,null);assert.ok(!JSON.stringify(f.sql.prepare("SELECT * FROM erp_audit_logs").all()).includes("Distinct-secret-123"));});
await test("history reconciles expired pending tasks with no connected node",async()=>{const f=fixture();await configure(f);const p=await preview(f);await enqueue(f,p);f.sql.exec("UPDATE collector_host_actions SET expires_ms=0");const history=await get(f);assert.equal(history.jobs[0].status,"expired");});
await test("expired claimed action invalidates readiness once and a later fresh Check restores it",async()=>{const f=fixture();await configure(f);await inspect(f);const p=await preview(f,"cpe-reboot");await enqueue(f,p);const j=(await claim(f)).job;f.sql.prepare("UPDATE collector_host_actions SET expires_ms=0 WHERE id=?").run(j.id);await get(f);assert.equal((await get(f)).rows[0].profile.capability_current,false);await inspect(f);assert.equal((await get(f)).rows[0].profile.capability_current,true);});
await test("cancellation rechecks current scope and cannot cancel a moved branch batch",async()=>{const f=fixture();await configure(f);const p=await preview(f,"cpe-inspect",{},2);await enqueue(f,p,2);f.sql.exec("UPDATE staff_branch_scopes SET branch_id=2,pop_id=20 WHERE staff_id=2");await rejected(post(f,{op:"cancel",batch_id:p.preview.id},2),403);await post(f,{op:"cancel",batch_id:p.preview.id},1);});
await test("idle, list, preview and queue processing never perform continuous CPE polling",async()=>{const f=fixture();await configure(f);for(let i=0;i<4;i++)assert.equal((await claim(f)).job,null);await get(f);assert.equal(networkCalls,0);});
await test("10,000 Branch All targets snapshot and enqueue atomically without truncation or duplicate clicks",async()=>{
  const f=fixture(),connector=await configure(f);
  f.sql.exec("DELETE FROM customer_router_support_profiles;DELETE FROM customer_network_devices;DELETE FROM customers;");
  f.sql.exec(`WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM n WHERE v<10000)
    INSERT INTO customers SELECT v,'Fixture '||v,'C'||v,'ppp'||v,1,101,NULL FROM n;
    INSERT INTO customer_network_devices SELECT id,id,'wifi_router','TP-Link','Fixture','S'||id,'test','unknown',101 FROM customers;`);
  f.sql.prepare(`INSERT INTO customer_router_support_profiles(tenant_id,inventory_id,customer_id,connector_id,acs_device_id,expected_serial,expected_manufacturer,verified_at,verified_connector_revision,capabilities)
    SELECT 'fixture',id,id,?,'acs-'||id,'S'||id,'TP-Link',CURRENT_TIMESTAMP,1,'{"reboot":true,"wifi":false}' FROM customers`).run(connector);
  const clocks={};let start=performance.now();
  const p=await preview(f,"cpe-reboot",{selection:{mode:"branch",branch_id:1}},2);clocks.preview_ms=Math.round(performance.now()-start);assert.equal(p.preview.count,10000);assert.equal(p.preview.total,10000);
  start=performance.now();await enqueue(f,p,2);clocks.enqueue_ms=Math.round(performance.now()-start);await enqueue(f,p,2);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM collector_host_actions").get().n,10000);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM customer_router_support_tasks").get().n,10000);
  start=performance.now();const claims=await Promise.all([claim(f),claim(f),claim(f)]);clocks.concurrent_claims_ms=Math.round(performance.now()-start);assert.equal(claims.filter(x=>x.job).length,2);
  start=performance.now();const history=await get(f,2);clocks.history_ms=Math.round(performance.now()-start);assert.equal(history.jobs.length,100);assert.equal(history.batches[0].target_count,10000);assert.equal(history.batches[0].counts.pending,9998);assert.equal(history.batches[0].counts.running,2);
  console.log("SCALE",JSON.stringify({...clocks,slowest_statements:f.env.DB.timings.sort((a,b)=>b.ms-a.ms).slice(0,3).map(x=>({...x,ms:Math.round(x.ms)}))}));
});
console.log(`PASS ${passed} customer-router-support scenarios (isolated SQLite; no device/network calls).`);
