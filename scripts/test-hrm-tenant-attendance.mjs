import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import vm from "node:vm";
import {DatabaseSync} from "node:sqlite";
import {transpileModule,ModuleKind,ScriptTarget} from "typescript";

const modules=new Map();
let now=Date.parse("2026-11-30T17:30:00Z");
class Clock extends Date {
 constructor(...args){super(...(args.length?args:[now]));}
 static now(){return now;}
}
const permission=new Set(["hrm.attendance.self"]);
let staff={staffId:7,role:"staff",name:"Fixture"};
let unavailable=false;
const auth={
 getStaffSession:async()=>staff,
 hasPermission:(_session,key)=>permission.has(key),
 isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin
};
function load(path){
 const file=resolve(path);
 if(modules.has(file))return modules.get(file);
 const output={};modules.set(file,output);
 const result=transpileModule(readFileSync(file,"utf8"),{fileName:file,reportDiagnostics:true,compilerOptions:{module:ModuleKind.CommonJS,target:ScriptTarget.ES2022}});
 assert.deepEqual(result.diagnostics||[],[],file);
 vm.runInNewContext(result.outputText,{exports:output,Date:Clock,Intl,Response,Request,URL,File,FormData,crypto:globalThis.crypto,console,
  require(name){
   if(name.endsWith("/auth.server"))return auth;
   if(name.endsWith("/hrm-absence-calendar.server"))return {loadAbsenceCalendars:async()=>new Map()};
   if(name.endsWith("/hrm-weekly-off"))return {scheduledOffDates:()=>[],monthlyWorkingDays:()=>22};
   assert.ok(name.startsWith("."),"Unexpected dependency: "+name);
   return load(resolve(dirname(file),name+".ts"));
  }},{filename:file});
 return output;
}
const punches=load("app/routes/api.hrm.attendance.tsx");
const myOverview=load("app/routes/api.hrm.my-overview.tsx");
const attendance=load("app/lib/hrm-attendance-reconcile.server.ts");
const time=load("app/lib/hrm-punch-state.ts");

assert.equal(time.hrmWorkDate(Date.parse("2026-11-30T17:59:59.999Z"),"Asia/Dhaka"),"2026-11-30");
assert.equal(time.hrmWorkDate(Date.parse("2026-11-30T18:00:00Z"),"Asia/Dhaka"),"2026-12-01");
assert.equal(time.hrmWorkDate(Date.parse("2026-11-30T23:59:59Z"),"Asia/Dhaka"),"2026-12-01");
assert.equal(time.hrmWorkDate(Date.parse("2026-12-01T00:00:00Z"),"Asia/Dhaka"),"2026-12-01");
assert.equal(time.hrmWorkDate(Date.parse("2026-11-30T18:15:00Z"),"America/Toronto"),"2026-11-30");
assert.equal(time.hrmLocalStamp(Date.parse("2026-07-01T01:22:33.456Z"),"Asia/Kathmandu"),"2026-07-01T07:07:33.456+05:45");
assert.equal(time.hrmLocalStamp(Date.parse("2026-03-08T07:05:00Z"),"America/Toronto"),"2026-03-08T03:05:00.000-04:00");
assert.equal(time.hrmCheckoutCooldownRemaining("2026-11-30T23:30:00+06:00",Date.parse("2026-11-30T17:30:59.500Z")),1);

const db=new DatabaseSync(":memory:");
db.exec(`
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 INSERT INTO settings VALUES('timezone','Asia/Dhaka');
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,hire_date TEXT,is_active INTEGER);
 INSERT INTO staff VALUES(7,'Fixture','2026-01-01',1),(9,'Other staff','2026-01-01',1);
 CREATE TABLE hrm_weekly_off_roster(staff_id INTEGER,weekday INTEGER,effective_from TEXT);
 CREATE TABLE hrm_attendance_locations(id INTEGER PRIMARY KEY,name TEXT,latitude REAL,longitude REAL,radius_m REAL,is_active INTEGER,branch_id INTEGER);
 INSERT INTO hrm_attendance_locations VALUES(1,'Fixture Site',23.5,90.5,100,1,NULL);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER, branch_id INTEGER);
 CREATE TABLE payroll(id INTEGER PRIMARY KEY,staff_id INTEGER,month TEXT,status TEXT,net_salary REAL,paid_date TEXT);
 CREATE TABLE employee_attendance(id INTEGER PRIMARY KEY,staff_id INTEGER,date TEXT,check_in TEXT,check_out TEXT,status TEXT,gross_hours REAL,break_minutes REAL,work_hours REAL,overtime_hours REAL,notes TEXT,UNIQUE(staff_id,date));
 CREATE TABLE hrm_attendance_events(id INTEGER PRIMARY KEY,device_id INTEGER,staff_id INTEGER,occurred_at TEXT,punch_type TEXT,source TEXT,latitude REAL,longitude REAL,location_accuracy REAL,raw_payload_json TEXT,processing_status TEXT,selfie_r2_key TEXT,selfie_sha256 TEXT,selfie_captured_at TEXT);
 CREATE TABLE hrm_payroll_rules(standard_work_hours INTEGER,is_default INTEGER,is_active INTEGER);
 INSERT INTO hrm_payroll_rules VALUES(8,1,1);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 INSERT INTO employee_attendance(id,staff_id,date,check_in,check_out,status,work_hours,notes) VALUES(90,9,'2026-11-30','2026-11-30T09:00:00+06:00','2026-11-30T17:00:00+06:00','late',8,'Preserve older tenant evidence');
`);
const d1={prepare(sql){return {bind(...values){return prepare(sql,values);},...prepare(sql,[])}}};
function prepare(sql,values){
 function statement(){if(unavailable)throw Error("private fixture outage");return db.prepare(sql);}
 return {all:async()=>({results:statement().all(...values)}),first:async()=>statement().get(...values)??null,
  run:async()=>{const w=statement().run(...values);return {success:true,meta:{changes:Number(w.changes),last_row_id:Number(w.lastInsertRowid)}}}};
}
const objects=new Map();
const env={DB:d1,CUSTOMER_DOCUMENTS:{put:async(key,obj)=>objects.set(key,obj),delete:async key=>objects.delete(key)}};
const context={cloudflare:{env}};
const checkJson=async(response,status)=>{
 assert.equal(response.status,status);
 assert.match(response.headers.get("Content-Type")||"",/^application\/json\b/i);
 return response.json();
};
const get=(api,path="",method="GET")=>api.loader({context,request:new Request("https://fixture.invalid/api/hrm/"+path,{method})});
const send=(punch,{confirm=false,day,origin="https://fixture.invalid"}={})=>{
 const form=new FormData(),bytes=new Uint8Array(1050);
 bytes.set([255,216,255]);bytes.set([255,217],bytes.length-2);
 for(const [key,value] of Object.entries({punch_type:punch,latitude:23.5,longitude:90.5,accuracy:10,position_timestamp:now,selfie_captured_at:now}))form.set(key,String(value));
 if(confirm)form.set("checkout_confirmed","1");
 if(day)form.set("checkout_work_date",day);
 form.set("selfie",new File([bytes],"synthetic.jpg",{type:"image/jpeg"}));
 return punches.action({context,request:new Request("https://fixture.invalid/api/hrm/attendance",{method:"POST",headers:{Origin:origin},body:form})});
};

staff=null;
await checkJson(await get(myOverview,"my-overview"),401);
staff={staffId:7,role:"staff",name:"Fixture"};
permission.clear();
await checkJson(await get(myOverview,"my-overview"),403);
permission.add("hrm.attendance.self");
await checkJson(await get(myOverview,"my-overview?month=bad"),400);
await checkJson(await myOverview.action(),405);
await checkJson(await get(myOverview,"my-overview","POST"),405);
unavailable=true;
await checkJson(await get(myOverview,"my-overview"),503);
await checkJson(await get(punches,"attendance"),503);
unavailable=false;
await checkJson(await send("check_in",{origin:"https://other.invalid"}),403);
assert.equal(objects.size,0,"Cross-origin request must not save a selfie");

await checkJson(await send("check_in"),200);
now=Date.parse("2026-11-30T17:30:30Z");
await checkJson(await send("check_out"),400);
const early=await send("check_out",{confirm:true});
assert.equal(early.headers.get("Retry-After"),"30");
await checkJson(early,409);
assert.equal(objects.size,1,"Cooldown must run before uploading evidence");
now=Date.parse("2026-11-30T17:40:00Z");
await checkJson(await send("break_start"),200);
now=Date.parse("2026-12-01T00:05:00Z")-6*3600000;
const dec=await checkJson(await get(punches,"attendance"),200);
assert.equal(dec.current_day,"2026-12-01");
assert.equal(dec.month,"2026-12");
assert.equal(dec.open_previous_shift?.attendance.date,"2026-11-30");
assert.equal(dec.open_previous_shift?.punches.some(p=>p.punch_type==="break_start"),true);
await checkJson(await send("check_in"),409);
await checkJson(await send("check_out",{confirm:true}),409);
await checkJson(await send("break_end"),200);
now=Date.parse("2026-12-01T00:10:00+06:00");
await checkJson(await send("check_out",{confirm:true,day:"2026-12-01"}),409);
const concurrent=await Promise.all([send("check_out",{confirm:true,day:"2026-11-30"}),send("check_out",{confirm:true,day:"2026-11-30"})]);
assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409],"Only one concurrent checkout persists");
const yesterday=db.prepare("SELECT check_in,check_out,gross_hours,break_minutes,work_hours FROM employee_attendance WHERE staff_id=7 AND date='2026-11-30'").get();
assert.equal(yesterday.check_out,"2026-12-01T00:10:00.000+06:00");
assert.equal(yesterday.gross_hours,0.67);
assert.equal(yesterday.break_minutes,25);
assert.equal(yesterday.work_hours,0.25);
now=Date.parse("2026-12-01T05:59:00+06:00");
await checkJson(await send("check_in"),200);
const month=await checkJson(await get(myOverview,"my-overview?month=2026-12&staff_id=9"),200);
assert.equal(month.staff_id,7,"Monthly JSON never exposes another staff record");
assert.deepEqual(month.days.map(d=>d.date),["2026-12-01"]);
const snapshot=db.prepare("SELECT check_in,check_out,status,work_hours,notes FROM employee_attendance WHERE id=90").get();
assert.equal(snapshot.work_hours,8);
assert.equal(snapshot.status,"late");
assert.equal(snapshot.notes,"Preserve older tenant evidence");
assert.equal(db.prepare("SELECT count(*) AS n FROM hrm_attendance_events WHERE staff_id=7").get().n,5);
assert.equal(objects.size,5);

db.exec("INSERT INTO payroll(staff_id,month,status) VALUES(7,'2026-12','approved')");
const lockedBefore=db.prepare("SELECT check_out,work_hours FROM employee_attendance WHERE staff_id=7 AND date='2026-12-01'").get();
const locked=await attendance.reconcileAttendanceDay(d1,7,"2026-12-01","Asia/Dhaka");
assert.equal(locked.locked,true);
assert.deepEqual(db.prepare("SELECT check_out,work_hours FROM employee_attendance WHERE staff_id=7 AND date='2026-12-01'").get(),lockedBefore);
db.exec("UPDATE settings SET value='America/Toronto' WHERE key='timezone'");
now=Date.parse("2026-12-02T01:00:00Z");
const local=await checkJson(await get(punches,"attendance"),200);
assert.equal(local.current_day,"2026-12-01");
assert.equal(local.timezone,"America/Toronto");
assert.equal(db.prepare("SELECT count(*) AS n FROM hrm_attendance_events WHERE staff_id=7").get().n,5,"Timezone changes never rewrite old evidence");
assert.match(readFileSync("app/routes.ts","utf8"),/route\("modules\/attendance", "routes\/hrm-my-attendance\.tsx"/);
assert.match(readFileSync("workers/app.ts","utf8"),/path === "\/modules\/attendance"\) return "hrm\.attendance\.self"/);
console.log("PASS: tenant midnight/DST, JSON failures, CSRF, staff isolation, checkout confirmation/cooldown/races, accurate overnight lunch, locked payroll and untouched historical rows");
