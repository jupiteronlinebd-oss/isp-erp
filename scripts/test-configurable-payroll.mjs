import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {createRequire} from "node:module";
import {resolve,dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";
import vm from "node:vm";
const require=createRequire(import.meta.url),ts=require("typescript");
const root=resolve(import.meta.dirname,"..");
const actors={active:{staffId:9,role:"staff",permissions:["hrm.payroll.generate","hrm.payroll.view","hrm.payroll.rules.manage"]}};
const cache=new Map();
function load(path){
 const file=resolve(root,path);if(cache.has(file))return cache.get(file);
 const exports={};cache.set(file,exports);
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
 assert.equal(code.diagnostics.length,0,file);
 vm.runInNewContext(code.outputText,{exports,Date,URL,Request,Response,Intl,Number,console,require(name){
  if(name.endsWith("/auth.server"))return {getStaffSession:async()=>actors.active,hasPermission:(s,p)=>s.permissions.includes(p),isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin};
  if(name.endsWith("/hrm-attendance-reconcile.server"))return {readHrmTimeZone:async db=>(await db.prepare("SELECT value FROM settings WHERE key='timezone'").first()).value};
  const base=resolve(dirname(file),name),target=[base+".ts",base+".tsx"].find(existsSync);if(!target)throw Error(name);
  return load(target);
 }},{filename:file});
 return exports;
}
const api=load("app/routes/api.hrm.payroll.tsx");
const ruleApi=load("app/routes/api.hrm.payroll-rules.tsx");
const calc=load("app/lib/hrm-configurable-payroll.ts");
const fixturePolicy={shiftStart:"09:00",shiftEnd:"17:00",weeklyOffs:[5,6],lateMode:"deduction",lateEvery:1,lateDeductionDays:1,holidayDutyBonus:250};
assert.equal(calc.configuredPayrollPolicy({...fixturePolicy,weeklyOffs:[5,5]}),null);
assert.equal(calc.configuredPayrollPolicy({...fixturePolicy,shiftEnd:"09:00"}),null);
assert.equal(calc.configuredPayrollPolicy({...fixturePolicy,shiftEnd:"04:00"}).shiftEnd,"04:00");
assert.equal(calc.payrollShiftInstant("2025-01-28","17:00","Asia/Dhaka"),Date.parse("2025-01-28T11:00:00Z"));
assert.equal(calc.payrollShiftInstant("2025-03-09","02:30","America/New_York"),null);
assert.equal(calc.payrollShiftInstant("2025-11-02","01:30","America/New_York"),null);
const pureShift={date:"2025-01-28",check_in:"2025-01-28T09:16:00+06:00",check_out:"2025-01-28T19:00:00+06:00",work_hours:9.23,break_minutes:30,status:"present"};
const input={basic:20000,advances:500,workingDays:20,standardHours:8,overtimeMultiplier:1.5,graceMinutes:15,absentDeduction:true,policy:fixturePolicy,timeZone:"Asia/Dhaka",absentDays:1,unpaidLeaveDays:0,presentDays:1,dutyDates:new Set(),shifts:[pureShift],breaksByDate:new Map([[pureShift.date,[{start:Date.parse("2025-01-28T18:00:00+06:00"),end:Date.parse("2025-01-28T18:30:00+06:00")}]]])};
const pure=calc.calculateConfiguredPayroll(input);
assert.equal(pure.ok,true);assert.equal(pure.overtimeHours,1.5);assert.equal(pure.overtimePay,281.25);assert.equal(pure.lateDeduction,1000);assert.equal(pure.net,17781.25);
const overnightPolicy={...fixturePolicy,shiftStart:"20:00",shiftEnd:"04:00"};
const overnightShift={...pureShift,date:"2025-01-31",check_in:"2025-01-31T20:00:00+06:00",check_out:"2025-02-01T06:00:00+06:00",work_hours:9.5};
const overnight=calc.calculateConfiguredPayroll({...input,policy:overnightPolicy,shifts:[overnightShift],breaksByDate:new Map([[overnightShift.date,[{start:Date.parse("2025-02-01T03:45:00+06:00"),end:Date.parse("2025-02-01T04:15:00+06:00")}]]])});
assert.equal(overnight.ok,true);assert.equal(overnight.lateDays,0);assert.equal(overnight.overtimeHours,1.75);assert.equal(overnight.overtimePay,328.13);
assert.equal(calc.payrollShiftWindow("2025-03-08",{...overnightPolicy,shiftEnd:"02:30"},"America/New_York"),null);
assert.equal(calc.payrollShiftWindow("2025-11-01",{...overnightPolicy,shiftEnd:"01:30"},"America/New_York"),null);
const half=calc.calculateConfiguredPayroll({...input,policy:{...fixturePolicy,lateMode:"half_day",lateEvery:3},shifts:[pureShift,pureShift,pureShift]});
assert.equal(half.lateDeduction,500);assert.equal(half.lateDays,3);
assert.equal(calc.calculateConfiguredPayroll({...input,shifts:[{...pureShift,check_out:null}]}).ok,false);
assert.equal(calc.calculateConfiguredPayroll({...input,breaksByDate:new Map()}).ok,false);
assert.equal(calc.calculateConfiguredPayroll({...input,advances:30000}).ok,false);

function database(zone){
 const native=new DatabaseSync(":memory:");
 native.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,salary REAL,hire_date TEXT,is_active INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE hrm_payroll_rules(id INTEGER PRIMARY KEY,rule_name TEXT,monthly_working_days INTEGER,standard_work_hours REAL,overtime_multiplier REAL,absent_deduction_enabled INTEGER,late_grace_minutes INTEGER,is_default INTEGER,is_active INTEGER,updated_at TEXT);
 CREATE TABLE payroll(id INTEGER PRIMARY KEY,staff_id INTEGER,month TEXT,basic_salary REAL,overtime_pay REAL,deductions REAL,bonus REAL,net_salary REAL,status TEXT,period_start TEXT,period_end TEXT,present_days INTEGER,absent_days INTEGER,overtime_hours REAL,generated_at TEXT,generated_by INTEGER,UNIQUE(staff_id,month));
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
 CREATE TABLE employee_attendance(staff_id INTEGER,date TEXT,status TEXT,check_in TEXT,check_out TEXT,work_hours REAL,break_minutes REAL,overtime_hours REAL);
 CREATE TABLE hrm_attendance_events(id INTEGER PRIMARY KEY,staff_id INTEGER,source TEXT,occurred_at TEXT,punch_type TEXT,processing_status TEXT);
 CREATE TABLE hrm_leave_policies(leave_type TEXT,is_paid INTEGER);
 CREATE TABLE leave_requests(staff_id INTEGER,start_date TEXT,end_date TEXT,leave_type TEXT,status TEXT);
 CREATE TABLE hrm_calendar_events(branch_id INTEGER,start_date TEXT,end_date TEXT,event_type TEXT,is_active INTEGER);
 CREATE TABLE hrm_employment_periods(staff_id INTEGER,start_date TEXT,end_date TEXT);
 CREATE TABLE hrm_attendance_day_reviews(staff_id INTEGER,work_date TEXT,decision TEXT,reason TEXT,reviewed_by INTEGER,reviewed_at TEXT);
 CREATE TABLE hrm_weekly_off_roster(staff_id INTEGER,weekday INTEGER,effective_from TEXT);
 INSERT INTO staff VALUES (9,'HR',0,NULL,0),(1,'First',20000,'2025-01-28',1),(2,'Existing',20000,'2025-01-28',1),(3,'Out-of-scope',90000,'2025-01-28',1);
 INSERT INTO staff_branch_scopes VALUES(9,5,7),(1,5,7),(2,5,7),(3,5,8);
 INSERT INTO hrm_payroll_rules VALUES(1,'Main',20,8,1.5,1,15,1,1,'before');
 INSERT INTO payroll(id,staff_id,month,net_salary,status) VALUES(81,2,'2025-01',777,'paid');
 INSERT INTO employee_attendance VALUES(1,'2025-01-28','present','2025-01-28T09:16:00+06:00','2025-01-28T19:00:00+06:00',9.23,30,1);
 INSERT INTO employee_attendance VALUES(1,'2025-01-31','present','2025-01-31T09:00:00+06:00','2025-01-31T17:00:00+06:00',8,0,0);
 INSERT INTO hrm_attendance_events VALUES(1,1,'Mobile GPS','2025-01-28T18:00:00+06:00','break_start','processed'), (2,1,'Mobile GPS','2025-01-28T18:30:00+06:00','break_end','processed');
 INSERT INTO hrm_leave_policies VALUES('sick',1);
 INSERT INTO leave_requests VALUES(1,'2025-01-29','2025-01-29','sick','approved');
 `);
 native.prepare("INSERT INTO settings VALUES ('timezone',?)").run(zone);
 const env={DB:{
  prepare(sql){
   const statement=(params)=>({
    first:async()=>native.prepare(sql).get(...params)??null,
    all:async()=>({results:native.prepare(sql).all(...params)}),
    run:async()=>statement(params).execute(),
    execute(){const meta=native.prepare(sql).run(...params);return {success:true,meta:{changes:Number(meta.changes),last_row_id:Number(meta.lastInsertRowid)}};}
   });
   return {...statement([]),bind(...params){return statement(params);}};
  },
  async batch(stmts){native.exec("BEGIN");try{const r=stmts.map(s=>s.execute());native.exec("COMMIT");return r;}catch(e){native.exec("ROLLBACK");throw e;}}
 }};
 return {native,env};
}
const A=database("Asia/Dhaka"),B=database("UTC");
const arg=(d,path,body)=>({context:{cloudflare:{env:d.env}},request:new Request("https://erp.example.test"+path,body?{method:"POST",headers:{"Origin":"https://erp.example.test","Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
assert.equal((await (await api.loader(arg(A,"/api/hrm/payroll?month=2025-01"))).json()).payroll[0].net_salary,777,"Legacy salary sheet still reads before migration");
const migration=readFileSync(resolve(root,"migrations/2026-11-27_configurable_hrm_payroll.sql"),"utf8");
for(const d of [A,B])d.native.exec(migration);
let r=await ruleApi.action(arg(A,"/api/hrm/payroll-rules",{policy:fixturePolicy,timeZone:"Asia/Dhaka",monthly_working_days:20,standard_work_hours:8,overtime_multiplier:1.5,late_grace_minutes:15,absent_deduction_enabled:true}));
assert.equal(r.status,200);
assert.equal(B.native.prepare("SELECT calculation_policy_json FROM hrm_payroll_rules").get().calculation_policy_json,null);
let advance={month:"2025-01",operation:"record_advance",staff_id:1,amount:500,paid_date:"2025-01-25",external_reference:"synthetic-voucher-A"};
assert.equal((await api.action(arg(A,"/api/hrm/payroll",{...advance,staff_id:3}))).status,409);
assert.equal((await api.action(arg(A,"/api/hrm/payroll",advance))).status,200);
assert.equal((await api.action(arg(A,"/api/hrm/payroll",advance))).status,409);
assert.equal((await api.action(arg(A,"/api/hrm/payroll",{month:"2099-01"}))).status,409);
r=await api.action(arg(A,"/api/hrm/payroll",{month:"2025-01"}));assert.equal(r.status,200);
let j=await r.json();
assert.equal(j.created,1,JSON.stringify(j));assert.equal(j.existing,1);assert.equal(j.failed,0);
const row=A.native.prepare("SELECT p.*,c.advance_deduction,c.late_deduction,c.absent_deduction FROM payroll p JOIN hrm_payroll_calculations c ON c.payroll_id=p.id WHERE p.staff_id=1").get();
assert.equal(row.net_salary,18031.25);assert.equal(row.overtime_pay,281.25);assert.equal(row.bonus,250);
assert.equal(row.advance_deduction,500);assert.equal(row.late_deduction,1000);assert.equal(row.absent_deduction,1000);
assert.equal(A.native.prepare("SELECT net_salary FROM payroll WHERE id=81").get().net_salary,777);
assert.equal(A.native.prepare("SELECT count(*) n FROM payroll WHERE staff_id=3").get().n,0);
assert.equal(B.native.prepare("SELECT count(*) n FROM hrm_salary_advances").get().n,0);
assert.equal(B.native.prepare("SELECT count(*) n FROM hrm_payroll_calculations").get().n,0);
assert.equal(A.native.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='hrm.payroll.draft.generated'").get().n,1);
assert.equal((await (await api.action(arg(A,"/api/hrm/payroll",{month:"2025-01"}))).json()).existing,2);
assert.equal((await api.action(arg(A,"/api/hrm/payroll",{...advance,external_reference:"synthetic-voucher-B"}))).status,409);
console.log("PASS: configured shift, grace, late thresholds, overtime/lunch, weekly holidays, paid leave, advance idempotency, tenant/Branch/POP and legacy payroll preservation");

const R=database("Asia/Dhaka");
R.native.exec(migration);
R.native.exec(`
 INSERT INTO staff VALUES
 (10,'Resigned',19999,'2024-01-02',0),(11,'Suspended',20000,'2024-01-01',0),
 (12,'Exited before month',20000,'2024-01-01',0),(13,'Rehired after month',80000,'2024-01-01',1),
 (14,'Inactive with recorded work only',20000,'2024-01-01',0),
 (15,'Inactive with no evidence',20000,'2024-01-01',0),(16,'Former with approved payroll',20000,'2024-01-01',0),
 (17,'Former in another POP',20000,'2024-01-01',0),(18,'Rehired before month',22000,'2025-01-28',1),
 (19,'Inactive in another branch',20000,'2024-01-01',0);
 INSERT INTO staff_branch_scopes VALUES(10,5,7),(11,5,7),(12,5,7),(13,5,7),(14,5,7),(15,5,7),(16,5,7),(17,5,8),(18,5,7),(19,6,7);
 INSERT INTO hrm_employment_periods VALUES
 (10,'2024-01-02','2025-01-20'),(11,'2024-01-01',NULL),(12,'2024-01-01','2024-12-30'),
 (13,'2024-01-01','2025-01-12'),(13,'2025-02-01',NULL),
 (16,'2024-01-01','2025-01-13'),(17,'2024-01-01','2025-01-13'),
 (18,'2024-01-01','2024-12-13'),(18,'2025-01-28',NULL),(19,'2024-01-01','2025-01-15');
 INSERT INTO employee_attendance VALUES(14,'2025-01-12','present','2025-01-12T09:00:00+06:00','2025-01-12T17:00:00+06:00',8,0,0);
 INSERT INTO payroll(id,staff_id,month,net_salary,status) VALUES(82,16,'2025-01',852,'approved');
 `);
assert.equal((await ruleApi.action(arg(R,"/api/hrm/payroll-rules",{policy:fixturePolicy,timeZone:"Asia/Dhaka",monthly_working_days:20,standard_work_hours:8,overtime_multiplier:1.5,late_grace_minutes:15,absent_deduction_enabled:true}))).status,200);
const accessBefore=R.native.prepare("SELECT id,is_active FROM staff ORDER BY id").all();
const payrollBefore=R.native.prepare("SELECT * FROM payroll WHERE id=82").get();
const loadReviewRun=()=>api.action(arg(R,"/api/hrm/payroll",{month:"2025-01",operation:"generate"})).then(res=>res.json());
const reviewRun=await loadReviewRun();
assert.equal(reviewRun.success,true,JSON.stringify(reviewRun));
assert.equal(reviewRun.created,1);
assert.equal(reviewRun.existing,2);
assert.deepEqual(reviewRun.reviews.map(r=>r.staffId),[10,11,13,14,18]);
assert.equal(reviewRun.needsReview,5);
assert.ok(reviewRun.reviews.every(r=>r.reason.includes("review")));
assert.equal(R.native.prepare("SELECT count(*) n FROM payroll WHERE staff_id IN (10,11,12,13,14,15,17,18,19)").get().n,0);
assert.deepEqual(R.native.prepare("SELECT * FROM payroll WHERE id=82").get(),payrollBefore);
assert.deepEqual(R.native.prepare("SELECT id,is_active FROM staff ORDER BY id").all(),accessBefore);
assert.deepEqual((await loadReviewRun()).reviews.map(r=>r.staffId),[10,11,13,14,18]);
console.log("PASS: closed-month payroll reviews scoped exit, suspension, rehire and legacy attendance without creating guessed drafts or modifying approved rows");

const Race=database("Asia/Dhaka");
Race.native.exec(migration);
assert.equal((await ruleApi.action(arg(Race,"/api/hrm/payroll-rules",{policy:fixturePolicy,timeZone:"Asia/Dhaka",monthly_working_days:20,standard_work_hours:8,overtime_multiplier:1.5,late_grace_minutes:15,absent_deduction_enabled:true}))).status,200);
const raceBatch=Race.env.DB.batch.bind(Race.env.DB);
Race.env.DB.batch=statements=>{
 // The account is active again, but the payroll calculation used the old episode evidence.
 Race.native.exec("INSERT INTO hrm_employment_periods VALUES(1,'2025-01-28','2025-01-30'),(1,'2025-02-01',NULL)");
 return raceBatch(statements);
};
const raced=await (await api.action(arg(Race,"/api/hrm/payroll",{month:"2025-01",operation:"generate"}))).json();
assert.equal(raced.created,0);
assert.equal(raced.needsReview,1);
assert.equal(raced.reviews[0].staffId,1);
assert.equal(Race.native.prepare("SELECT count(*) n FROM payroll WHERE staff_id=1").get().n,0);
console.log("PASS: dated employment is rechecked at the guarded payroll write");
