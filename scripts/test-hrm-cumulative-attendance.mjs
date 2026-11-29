import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const source=readFileSync(new URL("../app/lib/hrm-attendance-reconcile.server.ts",import.meta.url),"utf8");
const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {summarizeVerifiedAttendance,reconcileAttendanceDay}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const day="2026-11-29",p=(time,punch_type)=>({occurred_at:day+"T"+time+":00+06:00",punch_type,source:"fixture"});
const first=[p("08:00","check_in"),p("10:00","break_start"),p("10:30","break_end"),p("12:00","check_out")];
const second=[p("14:00","check_in"),p("18:00","check_out")];
const total=summarizeVerifiedAttendance([...first,...second]);
assert.equal(total.ok,true);assert.equal(total.grossHours,8);assert.equal(total.breakMinutes,30);assert.equal(total.workHours,7.5);assert.equal(total.completedShifts,2);
const open=summarizeVerifiedAttendance([...first,second[0]]);
assert.equal(open.ok,true);assert.equal(open.workHours,3.5);assert.equal(open.checkOut,null);
assert.equal(summarizeVerifiedAttendance([p("08:00","check_in"),p("08:01","check_in"),p("12:00","check_out")]).workHours,4);
assert.equal(summarizeVerifiedAttendance([p("08:00","check_in"),p("09:00","check_in"),p("12:00","check_out")]).ok,false);
assert.equal(summarizeVerifiedAttendance([p("08:00","check_in"),p("10:00","break_start"),p("12:00","check_out")]).ok,false);
assert.equal(summarizeVerifiedAttendance([], {check_in:first[0].occurred_at,check_out:first[3].occurred_at}).workHours,4);
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE hrm_attendance_events(id INTEGER PRIMARY KEY,staff_id INTEGER,occurred_at TEXT,punch_type TEXT,source TEXT,processing_status TEXT,device_id INTEGER,latitude REAL,longitude REAL,location_accuracy REAL,raw_payload_json TEXT,selfie_r2_key TEXT,selfie_sha256 TEXT,selfie_captured_at TEXT);CREATE TABLE employee_attendance(id INTEGER PRIMARY KEY,staff_id INTEGER,date TEXT,check_in TEXT,check_out TEXT,status TEXT,gross_hours REAL,break_minutes REAL,work_hours REAL,overtime_hours REAL,notes TEXT,UNIQUE(staff_id,date));CREATE TABLE payroll(id INTEGER PRIMARY KEY,staff_id INTEGER,month TEXT,status TEXT);CREATE TABLE hrm_payroll_rules(standard_work_hours REAL,is_default INTEGER,is_active INTEGER);INSERT INTO hrm_payroll_rules VALUES(8,1,1);");
function statement(sql,args=[]){return{bind(...a){return statement(sql,a)},all:async()=>({results:db.prepare(sql).all(...args)}),first:async()=>db.prepare(sql).get(...args)??null,run:async()=>({meta:db.prepare(sql).run(...args)})}}
const env={prepare:statement};
for(const e of [...first,...second])db.prepare("INSERT INTO hrm_attendance_events(staff_id,occurred_at,punch_type,source,processing_status) VALUES(1,?,?,?,'processed')").run(e.occurred_at,e.punch_type,e.source);
db.prepare("INSERT INTO hrm_attendance_events(staff_id,occurred_at,punch_type,source,processing_status) VALUES(2,?,?,?,'processed')").run(second[0].occurred_at,second[0].punch_type,second[0].source);
// Real kiosk provenance, independent of the current browser or whether it is still enabled.
db.exec(`UPDATE hrm_attendance_events SET source='Mobile GPS',device_id=8,raw_payload_json='{"origin":"shared_browser_kiosk","kiosk_device_id":8}' WHERE id=1`);
assert.equal((await reconcileAttendanceDay(env,1,day)).workHours,7.5);
assert.equal(db.prepare("SELECT work_hours FROM employee_attendance WHERE staff_id=1").get().work_hours,7.5);
assert.equal(db.prepare("SELECT count(*) n FROM employee_attendance WHERE staff_id=2").get().n,0);
db.exec("INSERT INTO payroll(staff_id,month,status) VALUES(1,'2026-11','approved')");
assert.equal((await reconcileAttendanceDay(env,1,day)).locked,true);
db.exec("INSERT INTO employee_attendance(staff_id,date,status) VALUES(2,'2026-11-29','leave')");
assert.equal((await reconcileAttendanceDay(env,2,day)).needsReview,true);
assert.equal(db.prepare("SELECT status FROM employee_attendance WHERE staff_id=2").get().status,"leave");
// Exercise the actual GPS action with in-memory SQLite, synthetic GPS/selfie,
 // and test boundaries for the session, kiosk cookie and private object store.
db.exec("CREATE TABLE hrm_attendance_locations(id INTEGER,name TEXT,latitude REAL,longitude REAL,radius_m REAL,is_active INTEGER,branch_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER);CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);INSERT INTO hrm_attendance_locations VALUES(1,'Fixture',1,1,300,1,NULL);");
const routeSource=readFileSync(new URL("../app/routes/api.hrm.attendance.tsx",import.meta.url),"utf8");
const route=ts.transpileModule(routeSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const routeModule={exports:{}};
const deps={
 "../lib/hrm-attendance-reconcile.server":{reconcileAttendanceDay},
 "../lib/hrm-punch-state":{},
 "../lib/hrm-shared-kiosk.server":{resolveSharedKiosk:async()=>null},
 "../lib/auth.server":{getStaffSession:async()=>({staffId:3,role:"staff"}),hasPermission:()=>true,isSameOrigin:()=>true},
};
const moment=Date.parse("2026-11-29T18:00:00+06:00");
class FixedDate extends Date {
 constructor(...args){super(...(args.length?args:[moment]));}
 static now(){return moment;}
}
new Function("exports","require","Date",route)(routeModule.exports,key=>{if(!Object.hasOwn(deps,key))throw Error("Unexpected test import "+key);return deps[key]},FixedDate);
const insert=db.prepare("INSERT INTO hrm_attendance_events(staff_id,occurred_at,punch_type,source,processing_status,device_id,raw_payload_json) VALUES(?,?,?,?,'processed',?,?)");
const dailySummary=db.prepare("INSERT INTO employee_attendance(staff_id,date,status,check_in) VALUES(?,?,'present',?)");
const event=(staff,time,punch,source="Mobile GPS",device=null,meta=null)=>insert.run(staff,p(time,punch).occurred_at,punch,source,device,meta);
dailySummary.run(3,day,p("09:03","check_in").occurred_at);
event(3,"09:00","check_in","Authorized Device",1,"not-json");
event(3,"09:03","check_in");
const photo=new Uint8Array(1200);photo.set([255,216,255]);photo.set([255,217],1198);
const gpsForm=()=>{
 const body=new FormData();
 body.set("selfie",new File([photo],"fixture.jpg",{type:"image/jpeg"}));
 for(const [k,v] of Object.entries({punch_type:"check_out",latitude:1,longitude:1,accuracy:10,position_timestamp:moment,selfie_captured_at:moment}))body.set(k,String(v));
 return body;
};
const action=()=>routeModule.exports.action({request:new Request("https://attendance.test.invalid/api/hrm/attendance",{method:"POST",body:gpsForm()}),context:{cloudflare:{env:{DB:env,CUSTOMER_DOCUMENTS:{put:async()=>{},delete:async()=>{}}}}}});
const success=await action(), successBody=await success.json();
assert.equal(success.status,200);assert.equal(successBody.reconciled,true);assert.equal(successBody.requires_review,false);
assert.equal(db.prepare("SELECT work_hours AS value FROM employee_attendance WHERE staff_id=3").get().value,9);
assert.equal(db.prepare("SELECT count(*) AS n FROM hrm_attendance_events WHERE staff_id=3").get().n,3);
// Distant source observations do not establish a single shift. The checkout
// remains reviewable and does not change the pre-existing daily summary.
db.exec("DELETE FROM hrm_attendance_events WHERE staff_id=3;DELETE FROM employee_attendance WHERE staff_id=3;");
dailySummary.run(3,day,p("09:00","check_in").occurred_at);
event(3,"09:00","check_in");
event(3,"13:00","check_in","Authorized Device",1);
const distant=await action(), distantBody=await distant.json();
assert.equal(distant.status,202);assert.equal(distantBody.reconciled,false);assert.equal(distantBody.requires_review,true);
const unchanged=db.prepare("SELECT check_in,check_out,work_hours FROM employee_attendance WHERE staff_id=3").get();
assert.equal(unchanged.check_in,p("09:00","check_in").occurred_at);assert.equal(unchanged.check_out,null);assert.equal(unchanged.work_hours,null);
const distantPending=db.prepare("SELECT processing_status,raw_payload_json FROM hrm_attendance_events WHERE staff_id=3 AND punch_type='check_out'").get();
assert.equal(distantPending.processing_status,"pending");
assert.match(JSON.parse(distantPending.raw_payload_json).reconciliation_review_reason,/too far apart/);
// Add a kiosk observation to exercise the review branch through the same GPS route.
db.exec("DELETE FROM hrm_attendance_events WHERE staff_id=3;DELETE FROM employee_attendance WHERE staff_id=3;");
dailySummary.run(3,day,p("09:03","check_in").occurred_at);
event(3,"09:00","check_in","Mobile GPS",8,JSON.stringify({origin:"shared_browser_kiosk",kiosk_device_id:8}));
event(3,"09:03","check_in","Authorized Device",1);
const review=await action(), reviewBody=await review.json();
assert.equal(review.status,202);assert.equal(reviewBody.reconciled,false);assert.equal(reviewBody.requires_review,true);
assert.match(reviewBody.message,/HR review/);
assert.equal(db.prepare("SELECT check_out FROM employee_attendance WHERE staff_id=3").get().check_out,null);
const audit=JSON.parse(db.prepare("SELECT after_json FROM erp_audit_logs ORDER BY rowid DESC LIMIT 1").get().after_json);
assert.equal(audit.requires_review,true);assert.equal(audit.review_queued,true);assert.equal(audit.reconciliation_review_reason,"Unpaired repeated check-in");
const pending=db.prepare("SELECT processing_status,raw_payload_json FROM hrm_attendance_events WHERE staff_id=3 AND punch_type='check_out'").get();
assert.equal(pending.processing_status,"pending");
assert.equal(JSON.parse(pending.raw_payload_json).reconciliation_review_reason,"Unpaired repeated check-in");
// No GPS proof means a device-only ambiguous repeat remains strict; genuine
// paired multi-shifts still accumulate correctly without charging the gap.
for(const time of ["09:00","09:03"])event(4,time,"check_in","Authorized Device",1);
event(4,"18:00","check_out","Authorized Device",1);
assert.equal((await reconcileAttendanceDay(env,4,day)).needsReview,true);
for(const e of [...first,...second])insert.run(5,e.occurred_at,e.punch_type,"Authorized Device",1,null);
assert.equal((await reconcileAttendanceDay(env,5,day)).workHours,7.5);
// Simulate an approval racing the GPS insert and reconciliation; distinguish
// saved evidence from an applied daily summary while honoring the payroll lock.
db.exec("DELETE FROM hrm_attendance_events WHERE staff_id=3;DELETE FROM employee_attendance WHERE staff_id=3;");
dailySummary.run(3,day,p("09:00","check_in").occurred_at);
event(3,"09:00","check_in","Authorized Device",1);
const racedDb={prepare(sql){
 const prepared=statement(sql);
 if(!sql.startsWith("INSERT INTO hrm_attendance_events"))return prepared;
 return{bind(...args){const bound=prepared.bind(...args);return{async run(){
  const result=await bound.run();
  db.exec("INSERT INTO payroll(staff_id,month,status) VALUES(3,'2026-11','approved')");
  return result;
 }}}};
}};
const lockedResponse=await routeModule.exports.action({request:new Request("https://attendance.test.invalid/api/hrm/attendance",{method:"POST",body:gpsForm()}),context:{cloudflare:{env:{DB:racedDb,CUSTOMER_DOCUMENTS:{put:async()=>{},delete:async()=>{}}}}}});
const lockedBody=await lockedResponse.json();
assert.equal(lockedResponse.status,202);assert.equal(lockedBody.reconciled,false);assert.equal(lockedBody.requires_review,true);
assert.equal(db.prepare("SELECT check_out FROM employee_attendance WHERE staff_id=3").get().check_out,null);
assert.equal(db.prepare("SELECT status FROM payroll WHERE staff_id=3").get().status,"approved");
assert.equal(db.prepare("SELECT processing_status FROM hrm_attendance_events WHERE staff_id=3 AND punch_type='check_out'").get().processing_status,"pending");
console.log("PASS actual GPS checkout: ordinary mixed-source 9h, distant punches queued without hours, strict kiosk review, payroll approval race and retained evidence");
db.close();
console.log("PASS cumulative attendance: separate closed shifts, off-duty gaps, lunch, duplicate evidence, open shifts, staff isolation and payroll locks");
