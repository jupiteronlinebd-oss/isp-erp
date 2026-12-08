// Actual IP network action, scope/tenant/feature helpers and original SQLite DDL.
// All configuration and allocation records below are isolated synthetic fixtures.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const plain=value=>JSON.parse(JSON.stringify(value)),compiled=new Map();
function load(path,dependencies={},globals={}){
 if(!compiled.has(path)){
  const output=ts.transpileModule(read(path),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.equal((output.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);compiled.set(path,output.outputText);
 }
 const module={exports:{}};
 runInNewContext(compiled.get(path),{module,exports:module.exports,Request,Response,URL,console,Date,...globals,
  require:name=>{assert.ok(Object.hasOwn(dependencies,name),"Unexpected import "+name);return dependencies[name];}
 },{filename:path,timeout:5000});return module.exports;
}
function table(path,name){const match=read(path).match(new RegExp("CREATE TABLE IF NOT EXISTS "+name+"\\s*\\([^;]+;","i"));assert.ok(match,name);return match[0];}
const origin="https://erp.example.invalid",permission="network.manage";
const principal=(id=1)=>({staffId:id,name:"Fixture Staff",email:"staff@example.invalid",role:id===1?"admin":"network_engineer",permissions:[permission]});
const allocate=status=>`INSERT INTO ip_address_allocations(network_id,ip_address,customer_id,status,label)
 VALUES(10,'192.0.2.8',1,'${status}','Preserved assignment')`;

function fixture(){
 const sql=new DatabaseSync(":memory:"),policy=new DatabaseSync(":memory:");
 sql.exec("PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;");policy.exec("PRAGMA foreign_keys=ON;");
 for(const name of ["staff","customers","network_devices","settings"])sql.exec(table("schema.sql",name));
 for(const name of ["roles","permissions","role_permissions","erp_audit_logs"])sql.exec(table("migrations/0012_rbac_payment_approvals.sql",name));
 sql.exec(table("migrations/0008_pop_module.sql","pops"));
 sql.exec(read("migrations/0015_branch_pop_scope.sql"));
 sql.exec(read("migrations/0024_mikrotik_routers.sql"));
 sql.exec(read("migrations/0038_branch_network_device_inventory.sql"));
 sql.exec(read("migrations/0026_ip_management.sql"));
 sql.exec(read("migrations/2026-11-29-tenant-installation-state.sql"));
 sql.exec(table("migrations/2026-12-05-mikrotik-sync-workspace.sql","mikrotik_managed_routers"));
 for(const name of ["saas_tenants","saas_licenses","saas_enterprise_controls"])policy.exec(table("apps/control-plane/schema.sql",name));
 policy.exec(`INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('fixture-tenant','Fixture','active');
  INSERT INTO saas_licenses(tenant_id,term,starts_at_ms) VALUES('fixture-tenant','lifetime',0);`);
 sql.exec(`INSERT INTO staff(id,name,email,role,is_active) VALUES
  (1,'Admin','admin@example.invalid','admin',1),(2,'Engineer','engineer@example.invalid','network_engineer',1),
  (3,'Foreign Engineer','foreign@example.invalid','network_engineer',1);
  INSERT INTO branches(id,branch_code,name,created_by) VALUES(1,'B1','First',1),(2,'B2','Second',1);
  INSERT INTO pops(id,pop_code,name,branch_id) VALUES(11,'P1','First POP',1),(12,'P12','Sibling POP',1),(21,'P2','Second POP',2);
  INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(2,1,11,1),(3,2,21,1);
  INSERT INTO erp_mikrotik_routers(id,name,host,username,password_ciphertext,branch_id,pop_id,is_active) VALUES
   (5,'Current router','first.example.invalid','fixture','cipher-fixture',1,11,1),
   (6,'Sibling router','sibling.example.invalid','fixture','cipher-fixture',1,12,1),
   (7,'Other branch','other.example.invalid','fixture','cipher-fixture',2,21,1),
   (8,'Retired router','retired.example.invalid','fixture','cipher-fixture',1,11,0);
  INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation)
   VALUES('owner_standalone',5,'POP','[]',1,'fixture');
  INSERT INTO customers(id,name,phone) VALUES(1,'Retained Customer','01700000000');
  INSERT INTO ip_networks(id,name,network_cidr,router_id,status,description,zone_name) VALUES
   (10,'Unused network','192.0.2.0/24',5,'active','Keep full audit snapshot','First Zone'),
   (20,'Retained other network','198.51.100.0/24',7,'active','Keep history','Second Zone'),
   (30,'Unassigned configuration','203.0.113.0/24',NULL,'planned',NULL,NULL),
   (50,'Unused retired configuration','198.18.0.0/24',8,'inactive',NULL,NULL),
   (60,'Sibling POP network','198.19.0.0/24',6,'active',NULL,NULL);
  INSERT INTO ip_networks(id,name,network_cidr,ip_version,router_id) VALUES(40,'Unused IPv6 network','2001:db8::/64',6,5);
  INSERT INTO ip_address_allocations(id,network_id,ip_address,customer_id,status,label) VALUES(100,20,'198.51.100.8',1,'released','Keep released history');
  INSERT INTO erp_audit_logs(id,actor_staff_id,action,module,entity_type,entity_id,after_json)
   VALUES(100,1,'fixture.original','network','ip_networks','20','{"preserve":true}');`);
 const incoming=[];
 for(const {name} of sql.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all())
  for(const fk of sql.prepare('PRAGMA foreign_key_list("'+name+'")').all())
   if(fk.table==="ip_networks")incoming.push([name,fk.from,fk.on_delete]);
 assert.deepEqual(incoming,[["ip_address_allocations","network_id","CASCADE"]]);
 const state={session:principal(),authCalls:0,authHook:null,batchHook:null,ack:null,uuid:null};
 const reads=[],batches=[],requests=[];
 function prepare(query,values=[]){return{query,values,bind(...args){return prepare(query,args);},
  async first(){reads.push({sql:query,bindings:[...values]});assert.match(query,/^\s*SELECT\b/i);return sql.prepare(query).get(...values)||null;},
  async all(){reads.push({sql:query,bindings:[...values]});assert.match(query,/^\s*SELECT\b/i);return{success:true,results:sql.prepare(query).all(...values)};},
  async run(){assert.fail("IP network deletion may not write outside a D1 batch: "+query);}};}
 const db={prepare,async batch(statements){
  batches.push(statements.map(s=>({sql:s.query,bindings:[...s.values]})));
  if(state.batchHook)await state.batchHook();
  const result=[];sql.exec("BEGIN IMMEDIATE");
  try{
   for(const s of statements){const q=sql.prepare(s.query);
    if(/^\s*SELECT\b/i.test(s.query))result.push({success:true,results:q.all(...s.values),meta:{changes:0}});
    else{const written=q.run(...s.values);result.push({success:true,results:[],meta:{changes:Number(written.changes)}});}}
   sql.exec("COMMIT");
  }catch(error){sql.exec("ROLLBACK");throw error;}
  if(state.ack==="lost")throw Error("Fixture acknowledgement lost after commit");
  if(state.ack==="truncated")return result.slice(0,3);
  if(state.ack==="wrong_receipt")result[3].results=[{receipt:'{"network_id":20,"operation_id":"foreign"}'}];
  return result;
 }};
 const registry={prepare(query){let args=[];const statement=policy.prepare(query);return{
  bind(...values){args=values;return this;},async first(){return statement.get(...args)||null;},async all(){return{success:true,results:statement.all(...args)};},
  async run(){assert.fail("Central registry must remain read-only");}};}};
 const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone"};
 const auth={getStaffSession:async(_env,request)=>{state.authCalls++;requests.push(request);if(state.authHook)await state.authHook(state.authCalls);return state.session;},
  hasPermission:(actor,key)=>actor.permissions.includes(key)||actor.permissions.includes("*"),
  isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin};
 const tenantPolicy=load("app/lib/payment-tenant-policy.server.ts");
 const installation=load("app/lib/installation-identity.server.ts",{"./payment-tenant-policy.server":tenantPolicy});
 const features=load("app/lib/enterprise-controls.server.ts",{
  "../config/enterprise-features.json":{default:JSON.parse(read("app/config/enterprise-features.json"))},
  "./installation-identity.server":installation,"./payment-tenant-policy.server":tenantPolicy});
 const ipam=load("app/lib/ipam.server.ts",{"./ipam":{},"./mikrotik-collection.server":{},"./customer-branch-scope.server":{},"./db":{}});
 const route=load("app/routes/api.ip-management.tsx",{"../lib/auth.server":auth,"../lib/ipam-prefix":{},
  "../lib/ipam-address.server":{},"../lib/ipam.server":ipam,"../lib/enterprise-controls.server":features,
  "../lib/installation-identity.server":installation},{crypto:{randomUUID:()=>state.uuid||randomUUID()}});
 const invoke=(id=10,options={})=>route.action({context:{cloudflare:{env}},request:new Request(origin+"/api/ip-management?id="+id,
  {method:options.method||"DELETE",headers:{Origin:options.origin||origin,Cookie:"session=fixture-session"}})});
 const tables=sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(x=>x.name);
 const snapshot=()=>Object.fromEntries(tables.map(name=>[name,plain(sql.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all())]));
 const target=(id=10)=>plain(sql.prepare("SELECT * FROM ip_networks WHERE id=?").get(id)||null);
 const logs=()=>plain(sql.prepare("SELECT * FROM erp_audit_logs WHERE action='network.ip_network.delete' ORDER BY id").all());
 const central=()=>{
  env.PAYMENT_POLICY_MODE="central_managed";env.PAYMENT_POLICY_TENANT_ID="fixture-tenant";env.PAYMENT_POLICY_DB=registry;
  sql.exec("INSERT INTO tenant_installation_state VALUES('fixture-tenant','00000000-0000-4000-8000-000000000001','fixture-signed-license',1); UPDATE mikrotik_managed_routers SET tenant_id='fixture-tenant';");
 };
 return{sql,policy,env,state,reads,batches,requests,invoke,snapshot,target,logs,central,close:()=>{sql.close();policy.close();}};
}

for(const actor of [1,2])for(const managed of [false,true]){
 const f=fixture();try{
  f.state.session=principal(actor);if(managed)f.central();
  const before=f.snapshot(),row=f.target();assert.equal((await f.invoke()).status,200);
  assert.equal(f.target(),null);assert.equal(f.logs().length,1);
  const audit=f.logs()[0];assert.equal(audit.actor_staff_id,actor);assert.equal(audit.module,"network");assert.equal(audit.entity_type,"ip_networks");assert.equal(audit.entity_id,"10");
  assert.deepEqual(JSON.parse(audit.before_json),row);assert.equal(JSON.parse(audit.after_json).deleted,true);
  assert.match(JSON.parse(audit.after_json).operation_id,/^[0-9a-f-]{36}$/);
  const after=f.snapshot();for(const name of Object.keys(before))if(!["ip_networks","erp_audit_logs","sqlite_sequence"].includes(name))assert.deepEqual(after[name],before[name],name);
  assert.deepEqual(after.ip_networks,before.ip_networks.filter(x=>x.id!==10));
  assert.deepEqual(after.erp_audit_logs.filter(x=>x.id===100),before.erp_audit_logs);
  assert.equal(f.batches.length,1);assert.equal(f.batches[0].length,4);assert.equal(f.state.authCalls,2);
  assert.notEqual(f.requests[0],f.requests[1]);assert.equal(f.requests[1].headers.get("Cookie"),"session=fixture-session");
  const committed=f.snapshot();assert.equal((await f.invoke()).status,404);assert.deepEqual(f.snapshot(),committed);
  assert.deepEqual(f.sql.prepare("PRAGMA foreign_key_check").all(),[]);
 }finally{f.close();}
}
for(const id of [30,50]){const f=fixture();try{assert.equal((await f.invoke(id)).status,200);assert.equal(f.target(id),null);}finally{f.close();}}
console.log("PASS authorized unused-network deletion, complete configuration audit and standalone/managed tenancy.");

for(const status of ["reserved","allocated","released"]){
 const f=fixture();try{f.sql.exec(allocate(status));const before=f.snapshot();assert.equal((await f.invoke()).status,409);assert.deepEqual(f.snapshot(),before);assert.equal(f.batches.length,0);}finally{f.close();}
}
for(const scenario of ["auth","permission","admin_permission","branch","pop","unassigned","inactive","origin","id","missing","method","foreign_owner","identity","unconfigured"]){
 const f=fixture();try{
  let id=10,options={},expected;
  if(scenario==="auth"){f.state.session=null;expected=401;}
  if(scenario==="permission"){f.state.session={...principal(2),permissions:[]};expected=403;}
  if(scenario==="admin_permission"){f.state.session={...principal(),permissions:[]};expected=403;}
  if(scenario==="branch"){f.state.session=principal(3);expected=404;}
  if(scenario==="pop"){f.state.session=principal(2);id=60;expected=404;}
  if(scenario==="unassigned"){f.state.session=principal(2);id=30;expected=404;}
  if(scenario==="inactive"){f.state.session=principal(2);id=50;expected=404;}
  if(scenario==="origin"){options.origin="https://foreign.example.invalid";expected=403;}
  if(scenario==="id"){id=-1;expected=400;}
  if(scenario==="missing"){id=999;expected=404;}
  if(scenario==="method"){options.method="PUT";expected=405;}
  if(scenario==="foreign_owner"){f.sql.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign'");expected=404;}
  if(scenario==="identity"){f.central();f.sql.exec("UPDATE tenant_installation_state SET tenant_id='foreign'");expected=403;}
  if(scenario==="unconfigured"){delete f.env.PAYMENT_POLICY_MODE;expected=503;}
  const before=f.snapshot();assert.equal((await f.invoke(id,options)).status,expected,scenario);assert.deepEqual(f.snapshot(),before,scenario);assert.equal(f.batches.length,0);
 }finally{f.close();}
}
console.log("PASS reserved/allocated/released history preservation and branch, POP, permission, ownership and identity denials.");

for(const scenario of ["off","on","locked","default_on","default_off","expired"]){
 const f=fixture();try{
  let expected=404;
  if(scenario==="on"){f.sql.exec("INSERT INTO settings(key,value) VALUES('enterprise.owner_standalone.ipam_visual','on')");expected=200;}
  if(["locked","default_on","default_off","expired"].includes(scenario)){
   f.central();f.policy.prepare("INSERT INTO saas_enterprise_controls(tenant_id,control_key,policy,updated_by) VALUES('fixture-tenant','feature.ipam_visual',?,'fixture')")
    .run(scenario==="expired"?"default_on":scenario);
   if(scenario==="locked")f.sql.exec("INSERT INTO settings(key,value) VALUES('enterprise.fixture-tenant.ipam_visual','on')");
   if(scenario==="default_on")expected=200;
   if(scenario==="expired")f.policy.exec("UPDATE saas_licenses SET term='custom',expires_at_ms=1");
  }
  const before=f.snapshot();assert.equal((await f.invoke(40)).status,expected,scenario);
  if(expected!==200){assert.deepEqual(f.snapshot(),before);assert.equal(f.batches.length,0);}
 }finally{f.close();}
}
console.log("PASS original IPv6 feature policy with local choices, managed defaults, central locks and expired licenses.");

for(const [name,statement] of Object.entries({
 allocation:allocate("released"),scope:"DELETE FROM staff_branch_scopes WHERE staff_id=2",
 router_scope:"UPDATE erp_mikrotik_routers SET pop_id=12 WHERE id=5",
 router_active:"UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=5",
 owner:"UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=5",
 configuration:"UPDATE ip_networks SET description='Concurrent change' WHERE id=10",
 account:"UPDATE staff SET is_active=0 WHERE id=2",role:"UPDATE staff SET role='staff' WHERE id=2"
})){
 const f=fixture();try{
  f.state.session=principal(2);let concurrent;
  f.state.batchHook=()=>{f.sql.exec(statement);concurrent=f.snapshot();};
  assert.equal((await f.invoke()).status,503,name);assert.deepEqual(f.snapshot(),concurrent,name);assert.ok(f.target());assert.equal(f.logs().length,0);
 }finally{f.close();}
}
for(const scenario of ["tenant","local_feature"]){
 const f=fixture();try{
  f.central();f.sql.exec("INSERT INTO settings(key,value) VALUES('enterprise.fixture-tenant.ipam_visual','on')");let concurrent;
  f.state.batchHook=()=>{f.sql.exec(scenario==="tenant"?"UPDATE tenant_installation_state SET tenant_id='foreign'":"UPDATE settings SET value='off' WHERE key='enterprise.fixture-tenant.ipam_visual'");concurrent=f.snapshot();};
  assert.equal((await f.invoke(scenario==="tenant"?10:40)).status,503);assert.deepEqual(f.snapshot(),concurrent);assert.equal(f.logs().length,0);
 }finally{f.close();}
}
for(const scenario of ["auth","permission","identity","feature"]){
 const f=fixture();try{
  f.central();f.sql.exec("INSERT INTO settings(key,value) VALUES('enterprise.fixture-tenant.ipam_visual','on')");
  let current;
  f.state.authHook=n=>{if(n!==2)return;
   if(scenario==="auth")f.state.session=null;
   if(scenario==="permission")f.state.session={...principal(),permissions:[]};
   if(scenario==="identity")f.sql.exec("UPDATE tenant_installation_state SET tenant_id='foreign'");
   if(scenario==="feature")f.sql.exec("UPDATE settings SET value='off' WHERE key='enterprise.fixture-tenant.ipam_visual'");
   current=f.snapshot();};
  const r=await f.invoke(scenario==="feature"?40:10);assert.equal(r.status,scenario==="auth"?401:scenario==="feature"?404:403);
  assert.deepEqual(f.snapshot(),current);assert.equal(f.batches.length,0);
 }finally{f.close();}
}
console.log("PASS concurrent allocations, complete-row edits, scope/account/tenant changes and fresh IPv6 permission checks.");

for(const [table,event,when] of [["erp_audit_logs","INSERT","NEW.action='network.ip_network.delete'"],["ip_networks","DELETE","OLD.id=10"]])
 for(const failure of ["ABORT","IGNORE"]){
  const f=fixture();try{
   f.sql.exec(`CREATE TRIGGER fixture_failure BEFORE ${event} ON ${table} WHEN ${when} BEGIN SELECT RAISE(${failure}${failure==="ABORT"?",'Fixture failure'":""}); END;`);
   const before=f.snapshot();assert.equal((await f.invoke()).status,503);assert.deepEqual(f.snapshot(),before);
  }finally{f.close();}
 }
{
 const f=fixture();try{
  f.sql.exec(`CREATE TRIGGER fixture_allocation AFTER INSERT ON erp_audit_logs WHEN NEW.action='network.ip_network.delete' BEGIN ${allocate("released")}; END;`);
  const before=f.snapshot();assert.equal((await f.invoke()).status,503);assert.deepEqual(f.snapshot(),before);
 }finally{f.close();}
}
for(const acknowledgement of ["lost","truncated","wrong_receipt"]){
 const f=fixture();try{
  f.state.ack=acknowledgement;const r=await f.invoke();assert.equal(r.status,503);assert.match((await r.json()).error,/Reload the IP network list/);
  assert.equal(f.target(),null);assert.equal(f.logs().length,1);const committed=f.snapshot();
  f.state.ack=null;assert.equal((await f.invoke()).status,404);assert.deepEqual(f.snapshot(),committed);
 }finally{f.close();}
}
for(const ignoreAudit of [false,true]){
 const f=fixture();try{
  f.state.uuid="00000000-0000-4000-8000-000000000001";
  f.sql.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(1,'network.ip_network.delete','network','ip_networks','10',?,?)")
   .run(JSON.stringify(f.target()),JSON.stringify({deleted:true,operation_id:f.state.uuid}));
  if(ignoreAudit)f.sql.exec("CREATE TRIGGER ignore_colliding_audit BEFORE INSERT ON erp_audit_logs WHEN NEW.action='network.ip_network.delete' BEGIN SELECT RAISE(IGNORE); END;");
  const before=f.snapshot();assert.equal((await f.invoke()).status,503);assert.deepEqual(f.snapshot(),before);
  assert.ok(f.target());assert.equal(f.logs().length,1,"Old receipt must not authorize deletion with an ignored new audit");
 }finally{f.close();}
}
console.log("PASS atomic rollback, unknown ACKs and operation collisions combined with ignored audits, without deletion or replay.");
