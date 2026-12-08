// Execute the actual HR route and scope SQL against original repository DDL.
// These isolated fixtures never access a provider or existing staff database.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import {execFileSync} from "node:child_process";
import ts from "typescript";

const source=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const plain=value=>JSON.parse(JSON.stringify(value));
function load(path,imports,extra={}){
 const module={exports:{}};
 const compiled=ts.transpileModule(source(path),{reportDiagnostics:true,
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
 assert.equal((compiled.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
 runInNewContext(compiled.outputText,{module,exports:module.exports,Request,Response,URL,console,...extra,
  require(name){assert.ok(Object.hasOwn(imports,name),"Unexpected import "+name);return imports[name];}},
  {filename:path,timeout:5000});
 return module.exports;
}
function table(path,name){
 const match=source(path).match(new RegExp("CREATE TABLE IF NOT EXISTS "+name+"\\s*\\([^;]+;","i"));
 assert.ok(match,"Original table DDL missing: "+name);return match[0];
}
const hasPermission=(s,key)=>s.permissions.includes(key)||s.permissions.includes("*");
const scope=load("app/lib/hrm-staff-scope.server.ts",{"./auth.server":{hasPermission}});
const origin="https://erp.example.invalid";
const baseBody={op:"create",name:"Fixture Employee",department:"Support",phone:"01712345678",
 office_phone:"01812345678",designation:"Engineer",position_name:"Field",remarks:"Reviewed fixture",
 employee_code:"",branch_id:1,pop_id:11};
const preservedTables=["staff","hrm_staff_profiles","staff_branch_scopes","erp_audit_logs","staff_auth",
 "staff_role_assignments","employee_attendance","payroll","hrm_staff_documents","sqlite_sequence"];
const retainedStaffSchema=JSON.parse(execFileSync("python3",["-B","-c",[
 "import sys,sqlite3,json", "sys.path.insert(0,'tools/disaster-recovery')",
 "from module_stage import retained_parent_key_schema", "db=sqlite3.connect(':memory:')",
 "db.execute('PRAGMA foreign_keys=ON')", "db.execute('CREATE TABLE staff(id INTEGER PRIMARY KEY)')",
 "print(json.dumps([r[3] for r in retained_parent_key_schema(db,['staff'])[0]['objects']]))"
].join("\n")],{encoding:"utf8",cwd:new URL("..",import.meta.url)}));

function fixture(retainedKeys=false){
 const db=new DatabaseSync(":memory:");
 db.exec("PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;");
 for(const name of ["staff","employee_attendance","payroll"])db.exec(table("schema.sql",name));
 for(const name of ["roles","permissions","role_permissions","staff_role_assignments","erp_audit_logs"])
  db.exec(table("migrations/0012_rbac_payment_approvals.sql",name));
 db.exec(table("migrations/0008_pop_module.sql","pops"));
 db.exec(table("migrations/0001_staff_auth.sql","staff_auth"));
 db.exec(source("migrations/0015_branch_pop_scope.sql"));
 db.exec(source("migrations/2026-11-12-hrm-staff-profiles-documents-scoped-onboarding.sql"));
 db.exec(`INSERT INTO staff(id,name,email,phone,role,is_active,salary) VALUES
  (1,'Fixture Admin','admin@example.invalid',NULL,'admin',1,100),
  (2,'Fixture HR','hr@example.invalid',NULL,'hr_manager',1,200),
  (3,'Preserved Employee','existing@example.invalid','01912345678','staff',1,300);
  INSERT INTO branches(id,branch_code,name,created_by) VALUES(1,'B1','First',1),(2,'B2','Second',1);
  INSERT INTO pops(id,pop_code,name,branch_id) VALUES(11,'P1','First POP',1),(21,'P2','Second POP',2);
  INSERT INTO staff_branch_scopes(id,staff_id,branch_id,pop_id,assigned_by) VALUES(9000,2,1,11,1),(9001,3,2,21,1);
  INSERT INTO hrm_staff_profiles(staff_id,employee_code,remarks,updated_by) VALUES(3,'E0003','Preserve',1);
  INSERT INTO erp_audit_logs(id,actor_staff_id,action,module,entity_type,entity_id,after_json)
   VALUES(12000,1,'fixture.original','hrm','staff','3','{"preserve":true}');
  INSERT INTO staff_auth(staff_id,password_hash,password_salt) VALUES(3,'fixture-hash','fixture-salt');
  INSERT INTO employee_attendance(staff_id,date,notes) VALUES(3,'2026-12-01','Preserve attendance');
  INSERT INTO payroll(staff_id,month,basic_salary,net_salary) VALUES(3,'2026-12',300,300);`);
 if(retainedKeys){
  db.exec(retainedStaffSchema[0]);
  db.exec("INSERT INTO _erp_retained_key_staff(parent_id) SELECT id FROM staff");
  for(const sql of retainedStaffSchema.slice(1))db.exec(sql);
 }
 let session={staffId:1,name:"Fixture Admin",email:"admin@example.invalid",role:"admin",permissions:["*"]};
 const state={batchHook:null,ack:null,uuid:null,receipts:[]};
 const prepared=[],batches=[];
 function prepare(sql,values=[]){
  prepared.push(sql);
  return {sql,values,bind(...args){return prepare(sql,args);},
   async first(){assert.match(sql,/^\s*SELECT\b/i);return db.prepare(sql).get(...values)||null;},
   async all(){assert.match(sql,/^\s*SELECT\b/i);return{success:true,results:db.prepare(sql).all(...values)};},
   async run(){assert.fail("Onboarding may not issue a standalone write: "+sql);}};
 }
 const D1={prepare,async batch(statements){
  batches.push(statements.map(s=>({sql:s.sql,bind_count:s.values.length})));
  if(state.batchHook)await state.batchHook();
  const results=[];
  db.exec("BEGIN IMMEDIATE");
  try{
   for(const statement of statements){
    const query=db.prepare(statement.sql);
    if(/^\s*(SELECT|WITH)\b/i.test(statement.sql))results.push({success:true,results:query.all(...statement.values),meta:{changes:0}});
    else{
     const before=Number(db.prepare("SELECT total_changes() n").get().n);
     const returned=query.columns().length?query.all(...statement.values):(query.run(...statement.values),[]);
     const direct=Number(db.prepare("SELECT changes() n").get().n);
     const total=Number(db.prepare("SELECT total_changes() n").get().n)-before;
     results.push({success:true,results:returned,meta:{changes:total,last_row_id:999999}});
     state.receipts.push({direct,total});
    }
   }
   db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
  if(state.ack==="lost")throw Error("Fixture response lost after successful commit");
  if(state.ack==="truncated")return results.slice(0,4);
  if(state.ack==="bad_id")results[5].results=[{receipt:JSON.stringify({staff_id:-7,employee_code:"STF--7"})}];
  if(state.ack==="bad_code")results[5].results=[{receipt:JSON.stringify({staff_id:4,employee_code:"WRONG"})}];
  if(state.ack==="bad_insert_id")results[1].results[0].created_staff_id=3;
  if(state.ack==="bad_insert_count")results[1].results[0].created_staff_rows=0;
  if(state.ack==="duplicate_insert_receipt")results[1].results.push({...results[1].results[0]});
  if(state.ack==="bad_count")results[0].meta.changes=0;
  return results;
 }};
 const auth={getStaffSession:async()=>session,isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin};
 const route=load("app/routes/api.hrm.staff-onboarding.tsx",{
  "../lib/auth.server":auth,"../lib/hrm-staff-scope.server":scope
 },{crypto:{randomUUID:()=>state.uuid||randomUUID()}});
 const invoke=(body={},options={})=>route.action({context:{cloudflare:{env:{DB:D1}}},
  request:new Request(origin+"/api/hrm/staff-onboarding",{method:options.method||"POST",
   headers:{Origin:options.origin||origin,"Content-Type":"application/json"},
   ...(options.method==="GET"?{}:{body:options.raw??JSON.stringify({...baseBody,...body})})})});
 const snapshot=()=>Object.fromEntries(preservedTables.map(name=>[name,plain(db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all())]));
 const newRows=()=>db.prepare("SELECT * FROM staff WHERE id>3 ORDER BY id").all();
 function complete(id,code){
  const row=db.prepare("SELECT * FROM staff WHERE id=?").get(id);
  assert.equal(row.role,"staff");assert.equal(row.is_active,0);assert.equal(row.salary,null);assert.equal(row.hire_date,null);
  const profile=db.prepare("SELECT * FROM hrm_staff_profiles WHERE staff_id=?").get(id);
  assert.equal(profile.employee_code,code);
  const assigned=db.prepare("SELECT * FROM staff_branch_scopes WHERE staff_id=?").all(id);
  assert.equal(assigned.length,1);
  const logs=db.prepare("SELECT * FROM erp_audit_logs WHERE action='hrm.staff.profile.create' AND entity_id=?").all(String(id));
  assert.equal(logs.length,1);
  assert.deepEqual(JSON.parse(logs[0].after_json),{employee_code:code,branch_id:assigned[0].branch_id,pop_id:assigned[0].pop_id,active:false,login_created:false});
  for(const name of ["staff_auth","staff_role_assignments","employee_attendance","payroll"])
   assert.equal(db.prepare('SELECT count(*) AS n FROM "'+name+'" WHERE staff_id=?').get(id).n,0);
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length,0);
 }
 return{db,state,prepared,batches,invoke,snapshot,newRows,complete,setSession:s=>{session=s;},close(){
  assert.equal(prepared.some(sql=>/^\s*DELETE\s+FROM\s+staff\b/i.test(sql)),false,"No compensating parent DELETE is issued");db.close();
 }};
}

for(const employee_code of ["","e0077"]){
 const f=fixture(),before=f.snapshot();
 try{
  const response=await f.invoke({employee_code,pop_id:null});
  assert.equal(response.status,201);assert.equal(response.headers.get("Cache-Control"),"private, no-store");
  const body=await response.json(),id=body.staff_id;
  assert.equal(id,4,"Returned identity is the staff ID, not scope/audit or last_row_id metadata");
  assert.equal(body.employee_code,employee_code?"E0077":"STF-4");
  f.complete(id,body.employee_code);
  assert.equal(f.batches.length,1);assert.equal(f.batches[0].length,6);
  const staff=f.db.prepare("SELECT * FROM staff WHERE id=?").get(id),profile=f.db.prepare("SELECT * FROM hrm_staff_profiles WHERE staff_id=?").get(id);
  assert.equal(staff.name,baseBody.name);assert.equal(staff.phone,baseBody.phone);assert.equal(staff.department,baseBody.department);
  for(const key of ["office_phone","designation","position_name","remarks"])assert.equal(profile[key],baseBody[key]);
  for(const name of preservedTables.filter(name=>name!=="sqlite_sequence")){
   const previous=before[name];assert.deepEqual(f.snapshot()[name].slice(0,previous.length),previous,"Existing "+name+" remains intact");
  }
 }finally{f.close();}
}
console.log("PASS onboarding success: one canonical batch, original DDL, stable identity, exact inactive/profile/scope/audit fields and preserved histories");

{
 const f=fixture(true);
 try{
  const response=await f.invoke({employee_code:"RETAINED_STAFF"});
  assert.equal(response.status,201,"A retained-parent trigger must not turn a committed creation into an error");
  const body=await response.json();f.complete(body.staff_id,"RETAINED_STAFF");
  assert.deepEqual(f.state.receipts[0],{direct:1,total:2});
  assert.equal(f.db.prepare("SELECT parent_id FROM _erp_retained_key_staff WHERE parent_id=?").get(body.staff_id).parent_id,body.staff_id);
  assert.throws(()=>f.db.prepare("DELETE FROM staff WHERE id=?").run(body.staff_id),/retained_parent_requires_archive/);
 }finally{f.close();}
}
console.log("PASS retained parent onboarding: one directly returned staff identity, two metadata changes, complete HR receipt and permanent key");

for(const table of ["staff","hrm_staff_profiles","staff_branch_scopes","erp_audit_logs"]){
 for(const failure of ["ABORT","IGNORE"]){
  const f=fixture();
  try{
   const condition=table==="staff"?"NEW.email LIKE 'new-%@staff-import.invalid'":table==="erp_audit_logs"?"NEW.action='hrm.staff.profile.create'":"NEW.staff_id>3";
   f.db.exec(`CREATE TRIGGER fixture_failure BEFORE INSERT ON ${table} WHEN ${condition} BEGIN SELECT RAISE(${failure}${failure==="ABORT"?",'fixture rejected insert'":""}); END;`);
   const before=f.snapshot();
   const response=await f.invoke();
   assert.equal(response.status,409,table+" "+failure);
   assert.deepEqual(f.snapshot(),before,"Every write and sequence rolls back after "+table+" "+failure);
   assert.equal(f.newRows().length,0);assert.equal(f.batches.length,1);
  }finally{f.close();}
 }
}
console.log("PASS atomic rollback: each staff/profile/scope/audit failure and silent RAISE(IGNORE) leaves no partial staff or sequence change");

{
 const f=fixture();
 try{
  const before=f.snapshot();
  for(const [body,options,status] of [
   [{},{origin:"https://foreign.example.invalid"},403],[{},{method:"GET"},403],
   [{},{raw:"[1]"},400],[{phone:"bad"},{},400],[{employee_code:"invalid code"},{},400],
   [{employee_code:"e0003"},{},409],[{name:"Preserved Employee",phone:"01912345678"},{},409],
   [{branch_id:1,pop_id:21},{},403]
  ])assert.equal((await f.invoke(body,options)).status,status);
  f.setSession(null);assert.equal((await f.invoke()).status,401);
  f.setSession({staffId:2,role:"hr_manager",permissions:[]});assert.equal((await f.invoke()).status,403);
  f.setSession({staffId:2,role:"hr_manager",permissions:["hrm.staff.create"]});
  assert.equal((await f.invoke({branch_id:2,pop_id:21})).status,403);
  assert.equal((await f.invoke({branch_id:1,pop_id:null})).status,403);
  assert.equal(f.batches.length,0);assert.deepEqual(f.snapshot(),before);
  const allowed=await f.invoke({employee_code:"TEAM_TEST"});assert.equal(allowed.status,201);
  f.complete((await allowed.json()).staff_id,"TEAM_TEST");
 }finally{f.close();}
}
console.log("PASS existing authorization/validation: origin, session, HR permission, branch/POP, duplicate code/person and inactive profile contract");

async function concurrent(sameCode){
 const f=fixture();
 try{
  let waiting=0,release;
  const ready=new Promise(resolve=>{release=resolve;});
  f.state.batchHook=async()=>{if(++waiting===2)release();await ready;};
  const responses=await Promise.all([
   f.invoke({name:"First concurrent",phone:"01712345671",employee_code:sameCode?"TEAM_RACE":""}),
   f.invoke({name:"Second concurrent",phone:"01712345672",employee_code:sameCode?"team_race":""})
  ]);
  assert.equal(waiting,2,"Both attempts passed preflight before either write batch began");
  assert.deepEqual(responses.map(r=>r.status).sort(),sameCode?[201,409]:[201,201]);
  assert.equal(f.newRows().length,sameCode?1:2);
  for(const response of responses)if(response.status===201){const row=await response.json();f.complete(row.staff_id,row.employee_code);}
  assert.equal(f.db.prepare("SELECT count(*) n FROM hrm_staff_profiles WHERE staff_id>3").get().n,f.newRows().length);
  assert.equal(f.db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='hrm.staff.profile.create'").get().n,f.newRows().length);
 }finally{f.close();}
}
await concurrent(false);await concurrent(true);
console.log("PASS interleaved creators: independent identities stay linked and a case-insensitive code conflict rolls back only its entire losing attempt");

{
 const f=fixture();
 try{
  f.state.uuid="11111111-1111-4111-8111-111111111111";
  f.db.prepare("UPDATE staff SET email=? WHERE id=3").run("new-"+f.state.uuid.replaceAll("-","")+"@staff-import.invalid");
  const before=f.snapshot();assert.equal((await f.invoke()).status,409);assert.deepEqual(f.snapshot(),before);
 }finally{f.close();}
}
for(const ack of ["lost","truncated","bad_id","bad_code","bad_count","bad_insert_id","bad_insert_count","duplicate_insert_receipt"]){
 const f=fixture();
 try{
  f.state.ack=ack;
  const response=await f.invoke({employee_code:"TEAM_ACK"});assert.equal(response.status,409);
  assert.match((await response.json()).error,/could not be confirmed; check Staff Directory before retrying/);
  assert.equal(f.newRows().length,1);f.complete(4,"TEAM_ACK");
  const committed=f.snapshot();f.state.ack=null;
  assert.equal((await f.invoke({employee_code:"TEAM_ACK"})).status,409);
  assert.deepEqual(f.snapshot(),committed,"An existing completed record is never deleted after an uncertain ACK");
  assert.equal(f.batches.length,1,"A retry with the same unique Employee ID is rejected during preflight");
 }finally{f.close();}
}
console.log("PASS collision/uncertain ACK: existing and fully committed staff records survive; invalid acknowledgements cannot claim creation or trigger deletion");
