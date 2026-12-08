// Exercise the actual NMS action and original repository DDL in isolated SQLite.
// No provider, existing database or network device is used by these fixtures.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const plain=value=>JSON.parse(JSON.stringify(value));
function table(path,name){
 const ddl=read(path).match(new RegExp("CREATE TABLE IF NOT EXISTS "+name+"\\s*\\([^;]+;","i"));
 assert.ok(ddl,"Original DDL missing for "+name);return ddl[0];
}
const permission="network.nms.topology.manage",origin="https://erp.example.invalid";
const principal=(id=1)=>({staffId:id,name:"Fixture Staff",email:"fixture@example.invalid",
 role:id===1?"admin":"network_engineer",permissions:id===1?[]:[permission]});
const referenceInsert={
 child:"INSERT INTO nms_splitters(id,parent_splitter_id,name,split_ratio) VALUES(40,10,'Child','1:2')",
 onu:"INSERT INTO nms_onu_paths(onu_id,leaf_splitter_id) VALUES(30,10)",
 feed:"INSERT INTO nms_fiber_joint_feeds(splitter_id,route_id,core_number,vertex_index,joint_name) VALUES(10,50,1,0,'Existing TJ')",
 alert:"INSERT INTO nms_alert_events(id,splitter_id,severity,message,resolved_at) VALUES(70,10,'warning','Preserved optical warning','2026-12-01 00:00:00')"
};

function fixture(){
 const sql=new DatabaseSync(":memory:");
 sql.exec("PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;");
 for(const name of ["staff","customers","network_devices","fiber_routes"])sql.exec(table("schema.sql",name));
 for(const name of ["roles","permissions","role_permissions"])
  sql.exec(table("migrations/0012_rbac_payment_approvals.sql",name));
 sql.exec(table("migrations/0008_pop_module.sql","pops"));
 sql.exec(read("migrations/0015_branch_pop_scope.sql"));
 sql.exec(read("migrations/0144_nms_runtime_schema.sql"));
 sql.exec(read("migrations/2026-11-30_fiber_gis.sql"));
 sql.exec(`INSERT INTO staff(id,name,email,role,is_active) VALUES
  (1,'Head Admin','head@example.invalid','admin',1),
  (2,'Engineer','engineer@example.invalid','network_engineer',1),
  (3,'Other Engineer','other@example.invalid','network_engineer',1);
  INSERT INTO branches(id,branch_code,name,created_by) VALUES(1,'B1','First',1),(2,'B2','Second',1);
  INSERT INTO pops(id,pop_code,name,branch_id) VALUES(11,'P1','First POP',1),(21,'P2','Second POP',2);
  INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(2,1,11,1),(3,2,21,1);
  INSERT INTO network_devices(id,name,type,status) VALUES(5,'Fixture OLT','olt','online');
  INSERT INTO nms_olt_onus(id,olt_device_id,pon_port_key,onu_key) VALUES(30,5,'PON 1','ONU 1');
  INSERT INTO nms_splitters(id,branch_id,pop_id,parent_olt_device_id,parent_pon_key,name,split_ratio,created_by_staff_id)
   VALUES(10,1,11,5,'PON 1','Unused splitter','1:8',1),(20,2,21,5,'PON 2','Other splitter','1:4',1);
  INSERT INTO fiber_routes(id,name,from_device_id,to_device_id,path_coordinates) VALUES(50,'Existing feeder',5,5,'[[90,23],[90.1,23.1]]');
  INSERT INTO nms_alert_events(id,splitter_id,severity,message) VALUES(60,20,'critical','Keep unrelated history');
  INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,source_timestamp)
   VALUES(5,'pon','PON 1','tx_power_dbm',3.5,'2026-12-01 00:00:00');
  INSERT INTO nms_audit_logs(id,actor_staff_id,action,entity_type,entity_id,after_json)
   VALUES(100,1,'fixture_original','nms_splitters','20','{"preserve":true}');`);
 // Fail if original splitter references expand without being covered here.
 const incoming=[];
 for(const {name} of sql.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all())
  for(const fk of sql.prepare('PRAGMA foreign_key_list("'+name+'")').all())
   if(fk.table==="nms_splitters")incoming.push([name,fk.from,fk.on_delete]);
 assert.deepEqual(incoming.sort(),[
  ["nms_alert_events","splitter_id","SET NULL"],["nms_fiber_joint_feeds","splitter_id","CASCADE"],
  ["nms_onu_paths","leaf_splitter_id","SET NULL"],["nms_splitters","parent_splitter_id","SET NULL"]].sort());
 const state={session:principal(),authCalls:0,authHook:null,batchHook:null,ack:null,uuid:null};
 const batches=[],requests=[];
 function prepare(query,values=[]){return{query,values,bind(...args){return prepare(query,args);},
  async first(){assert.match(query,/^\s*SELECT\b/i);return sql.prepare(query).get(...values)||null;},
  async all(){assert.match(query,/^\s*SELECT\b/i);return{success:true,results:sql.prepare(query).all(...values)};},
  async run(){assert.fail("Splitter deletion must not issue a standalone mutation: "+query);}};}
 const db={prepare,async batch(statements){
  batches.push(statements.map(s=>({sql:s.query,bindings:[...s.values]})));
  if(state.batchHook)await state.batchHook();
  const result=[];sql.exec("BEGIN IMMEDIATE");
  try{
   for(const s of statements){
    const q=sql.prepare(s.query);
    if(/^\s*SELECT\b/i.test(s.query))result.push({success:true,results:q.all(...s.values),meta:{changes:0}});
    else {const written=q.run(...s.values);result.push({success:true,results:[],meta:{changes:Number(written.changes)}});}
   }
   sql.exec("COMMIT");
  }catch(error){sql.exec("ROLLBACK");throw error;}
  if(state.ack==="lost")throw Error("Fixture acknowledgement lost after commit");
  if(state.ack==="truncated")return result.slice(0,3);
  if(state.ack==="wrong_receipt")result[3].results=[{receipt:'{"splitter_id":20,"operation_id":"foreign"}'}];
  return result;
 }};
 const auth={
  getStaffSession:async(_env,request)=>{state.authCalls++;requests.push(request);if(state.authHook)await state.authHook(state.authCalls);return state.session;},
  isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin,
  hasPermission:(actor,key)=>actor.permissions.includes(key)||actor.permissions.includes("*")
 };
 const dependencies={"../lib/auth.server":auth,"../lib/collector-profiles.server":{},"../lib/hardware-permissions.server":{},
  "../lib/hardware-permissions":{},"../lib/nms-snmp-secret.server":{},"../lib/customer-branch-scope.server":{},
  "../lib/online-client-monitoring.server":{},"../lib/verified-customer-onu.server":{}};
 const module={exports:{}};
 const compiled=ts.transpileModule(read("app/routes/api.nms.tsx"),{reportDiagnostics:true,
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
 assert.equal((compiled.diagnostics||[]).filter(x=>x.category===ts.DiagnosticCategory.Error).length,0);
 runInNewContext(compiled.outputText,{module,exports:module.exports,Request,Response,URL,console,
  crypto:{randomUUID:()=>state.uuid||randomUUID()},
  require:name=>{assert.ok(Object.hasOwn(dependencies,name),"Unexpected import "+name);return dependencies[name];}
 },{filename:"app/routes/api.nms.tsx",timeout:5000});
 const invoke=(id=10,options={})=>module.exports.action({context:{cloudflare:{env:{DB:db}}},
  request:new Request(origin+"/api/nms",{method:"POST",headers:{Origin:options.origin||origin,
   Cookie:"session=fixture-session","Content-Type":"application/json"},
   body:options.raw??JSON.stringify({operation:"delete_splitter",id})})});
 const tables=sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(x=>x.name);
 const snapshot=()=>Object.fromEntries(tables.map(name=>[name,plain(sql.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all())]));
 const logs=()=>plain(sql.prepare("SELECT * FROM nms_audit_logs WHERE action='splitter_deleted' ORDER BY id").all());
 const target=()=>sql.prepare("SELECT * FROM nms_splitters WHERE id=10").get();
 return {sql,state,batches,requests,invoke,snapshot,logs,target,close:()=>sql.close()};
}

// A permitted unused configuration deletion commits exactly one durable audit.
for(const id of [1,2]){
 const f=fixture();try{
  f.state.session=principal(id);const before=f.snapshot();
  const r=await f.invoke();assert.equal(r.status,200);assert.deepEqual(await r.json(),{success:true});
  assert.equal(f.target(),undefined);assert.equal(f.logs().length,1);
  const audit=f.logs()[0],payload=JSON.parse(audit.after_json);
  assert.equal(audit.actor_staff_id,id);assert.equal(audit.entity_type,"nms_splitters");assert.equal(audit.entity_id,"10");
  assert.deepEqual(JSON.parse(audit.before_json),before.nms_splitters.find(row=>row.id===10));
  assert.equal(payload.name,"Unused splitter");assert.match(payload.operation_id,/^[0-9a-f-]{36}$/);
  const after=f.snapshot();
  for(const name of Object.keys(before))if(!["nms_splitters","nms_audit_logs","sqlite_sequence"].includes(name))assert.deepEqual(after[name],before[name],name);
  assert.deepEqual(after.nms_splitters,before.nms_splitters.filter(x=>x.id!==10));
  assert.deepEqual(after.nms_audit_logs.filter(x=>x.id===100),before.nms_audit_logs);
  assert.equal(f.batches.length,1);assert.equal(f.batches[0].length,4);
  assert.equal(f.state.authCalls,2);assert.notEqual(f.requests[0],f.requests[1]);
  assert.equal(f.requests[1].bodyUsed,false);assert.equal(f.requests[1].headers.get("Cookie"),"session=fixture-session");
  const committed=f.snapshot();assert.equal((await f.invoke()).status,404);assert.deepEqual(f.snapshot(),committed);
  assert.deepEqual(f.sql.prepare("PRAGMA foreign_key_check").all(),[]);
 }finally{f.close();}
}
console.log("PASS unused splitter deletion, original audit fields, fresh authentication and preserved records.");

// Existing child, ONU, feed and even resolved alert references prevent deletion.
for(const [name,statement] of Object.entries(referenceInsert)){
 const f=fixture();try{
  f.sql.exec(statement);const before=f.snapshot();
  const response=await f.invoke();assert.equal(response.status,409,name);
  assert.deepEqual(f.snapshot(),before,name);assert.equal(f.batches.length,0,name);
 }finally{f.close();}
}
for(const scenario of ["unauthenticated","permission","scope","bad_id","missing","origin","json"]){
 const f=fixture();try{
  let id=10,options={},expected;
  if(scenario==="unauthenticated"){f.state.session=null;expected=401;}
  if(scenario==="permission"){f.state.session={...principal(2),permissions:[]};expected=403;}
  if(scenario==="scope"){f.state.session=principal(3);expected=403;}
  if(scenario==="bad_id"){id=-1;expected=400;}
  if(scenario==="missing"){id=999;expected=404;}
  if(scenario==="origin"){options.origin="https://foreign.example.invalid";expected=403;}
  if(scenario==="json"){options.raw="not-json";expected=400;}
  const before=f.snapshot();assert.equal((await f.invoke(id,options)).status,expected,scenario);
  assert.deepEqual(f.snapshot(),before,scenario);assert.equal(f.batches.length,0);
 }finally{f.close();}
}
console.log("PASS all original FK reference families, audit-history preservation, permission and request denials.");

// Interleavings occur after every preflight read but before the D1 transaction.
for(const [name,statement] of Object.entries({...referenceInsert,
 scope:"DELETE FROM staff_branch_scopes WHERE staff_id=2",
 location:"UPDATE nms_splitters SET branch_id=2,pop_id=21 WHERE id=10",
 renamed:"UPDATE nms_splitters SET name='Concurrent rename' WHERE id=10",
 ratio:"UPDATE nms_splitters SET split_ratio='1:16' WHERE id=10",
 fiber:"UPDATE nms_splitters SET fiber_length_m=99,fusion_splice_count=3 WHERE id=10",
 geometry:"UPDATE nms_splitters SET latitude=23.75,longitude=90.5 WHERE id=10",
 parent:"UPDATE nms_splitters SET parent_splitter_id=20 WHERE id=10",
 pon:"UPDATE nms_splitters SET parent_pon_key='Concurrent PON' WHERE id=10",
 disabled:"UPDATE staff SET is_active=0 WHERE id=2",
 role:"UPDATE staff SET role='staff' WHERE id=2"})){
 const f=fixture();try{
  f.state.session=principal(2);let concurrent;
  f.state.batchHook=()=>{f.sql.exec(statement);concurrent=f.snapshot();};
  assert.equal((await f.invoke()).status,503,name);
  assert.deepEqual(f.snapshot(),concurrent,name);assert.ok(f.target(),name);assert.equal(f.logs().length,0,name);
 }finally{f.close();}
}
for(const change of [null,{...principal(2),permissions:[]},principal(3)]){
 const f=fixture();try{
  f.state.session=principal(2);f.state.authHook=n=>{if(n===2)f.state.session=change;};
  const before=f.snapshot(),r=await f.invoke();assert.equal(r.status,change?.staffId===2?403:401);
  assert.deepEqual(f.snapshot(),before);assert.equal(f.batches.length,0);
 }finally{f.close();}
}
console.log("PASS concurrent dependency creation, scope/location/account changes and fresh permission revocation.");

// Actual SQLite ABORT and IGNORE behaviors must leave neither half of the write.
for(const [table,event,condition] of [
 ["nms_audit_logs","INSERT","NEW.action='splitter_deleted'"],["nms_splitters","DELETE","OLD.id=10"]
])for(const failure of ["ABORT","IGNORE"]){
 const f=fixture();try{
  f.sql.exec(`CREATE TRIGGER fixture_failure BEFORE ${event} ON ${table} WHEN ${condition}
   BEGIN SELECT RAISE(${failure}${failure==="ABORT"?",'Fixture failure'":""}); END;`);
  const before=f.snapshot();const r=await f.invoke();assert.equal(r.status,503,table+" "+failure);
  assert.deepEqual(f.snapshot(),before,table+" "+failure);
  assert.equal(f.logs().length,0);assert.ok(f.target());
 }finally{f.close();}
}
{
 const f=fixture();try{
  f.sql.exec(`CREATE TRIGGER fixture_reference AFTER INSERT ON nms_audit_logs WHEN NEW.action='splitter_deleted'
   BEGIN ${referenceInsert.feed}; END;`);
  const before=f.snapshot();assert.equal((await f.invoke()).status,503);assert.deepEqual(f.snapshot(),before);
 }finally{f.close();}
}
console.log("PASS audit/deletion abort and silent-ignore rollback, including references introduced inside the transaction.");

for(const acknowledgement of ["lost","truncated","wrong_receipt"]){
 const f=fixture();try{
  f.state.ack=acknowledgement;const r=await f.invoke();assert.equal(r.status,503);
  assert.match((await r.json()).error,/Reload the topology/);assert.equal(f.target(),undefined);assert.equal(f.logs().length,1);
  const committed=f.snapshot();f.state.ack=null;assert.equal((await f.invoke()).status,404);assert.deepEqual(f.snapshot(),committed);
 }finally{f.close();}
}
for(const ignoreAudit of [false,true]){
 const f=fixture();try{
  f.state.uuid="00000000-0000-4000-8000-000000000001";
  f.sql.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,before_json,after_json) VALUES(1,'splitter_deleted','nms_splitters','10',?,?)")
   .run(JSON.stringify(f.target()),JSON.stringify({name:"Unused splitter",operation_id:f.state.uuid}));
  if(ignoreAudit)f.sql.exec("CREATE TRIGGER ignore_colliding_audit BEFORE INSERT ON nms_audit_logs WHEN NEW.action='splitter_deleted' BEGIN SELECT RAISE(IGNORE); END;");
  const before=f.snapshot();assert.equal((await f.invoke()).status,503);assert.deepEqual(f.snapshot(),before);
  assert.ok(f.target());assert.equal(f.logs().length,1,"Old receipt must not authorize deletion with an ignored new audit");
 }finally{f.close();}
}
console.log("PASS unknown acknowledgements and operation collisions combined with ignored audits, without deletion or replay.");
