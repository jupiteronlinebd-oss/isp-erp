import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {transpileModule,ModuleKind,ScriptTarget} from "typescript";
const moduleUrl=async(path,replacement)=>{
 let source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
 if(replacement)source=source.replace('from "./hrm-weekly-off"', 'from "'+replacement+'"');
 const output=transpileModule(source,{compilerOptions:{module:ModuleKind.ESNext,target:ScriptTarget.ES2022}}).outputText;
 return "data:text/javascript;base64,"+Buffer.from(output).toString("base64");
};
const weekly=await moduleUrl("app/lib/hrm-weekly-off.ts");
const a=await import(await moduleUrl("app/lib/hrm-absence-calendar.ts",weekly));
const rota=[{staff_id:1,weekday:5,effective_from:"2026-11-01"}];
const base={month:"2026-11",today:"2026-11-12",roster:rota,attendance:[]};
let r=a.calculateAbsenceCalendar(base);
assert.equal(r.absentDates.length,10,"November 1-11: 10 working days, Friday is off");
assert.ok(!r.absentDates.includes("2026-11-06"),"Weekly off never absent");
assert.ok(!r.absentDates.includes("2026-11-12"),"Current day not marked absent");
r=a.calculateAbsenceCalendar({...base,attendance:[{date:"2026-11-11",status:"present",check_in:"2026-11-11T09:00"}]});
assert.equal(r.absentDates.length,9);
r=a.calculateAbsenceCalendar({...base,approvedLeaves:[{start_date:"2026-11-10",end_date:"2026-11-11"}]});
assert.equal(r.absentDates.length,8,"Approved leave excluded");
r=a.calculateAbsenceCalendar({...base,holidays:[{start_date:"2026-11-04",end_date:"2026-11-04"}]});
assert.equal(r.absentDates.length,9,"Holiday excluded");
r=a.calculateAbsenceCalendar({...base,hireDate:"2026-11-09"});
assert.deepEqual(r.absentDates,["2026-11-09","2026-11-10","2026-11-11"],"Pre-employment excluded");
r=a.calculateAbsenceCalendar({...base,roster:[{staff_id:1,weekday:5,effective_from:"2026-11-12"}]});
assert.equal(r.absentDates.length,0,"Past dates before roster are not silently penalized");
assert.equal(r.unconfiguredDates.length,11,"Pre-roster missing dates need HR review");
r=a.calculateAbsenceCalendar({...base,roster:[{staff_id:1,weekday:5,effective_from:"2026-11-12"}],attendance:[{date:"2026-11-03",status:"present",check_in:"2026-11-03T09:00"}]});
assert.equal(r.unconfiguredDates.length,10,"A recorded present day must not be Needs Roster");
assert.deepEqual(r.presentDates,["2026-11-03"],"Evidence of actual presence is honored without a rota");
r=a.calculateAbsenceCalendar({...base,roster:[],approvedLeaves:[{start_date:"2026-11-02",end_date:"2026-11-02"}]});
assert.equal(r.unconfiguredDates.length,10,"Approved leave before roster setup is not Needs Roster");
assert.deepEqual(r.leaveDates,["2026-11-02"]);
r=a.calculateAbsenceCalendar({...base,roster:[],holidays:[{start_date:"2026-11-01",end_date:"2026-11-01"}]});
assert.equal(r.unconfiguredDates.length,10,"Holiday before roster setup is not Needs Roster");

r=a.calculateAbsenceCalendar({...base,roster:[{staff_id:1,weekday:5,effective_from:"2026-11-01"}],employmentPeriods:[{start_date:"2026-11-01",end_date:"2026-11-04"},{start_date:"2026-11-10",end_date:null}]});
assert.equal(r.absentDates.length,6,"Exit/rejoin employment gap excluded");
r=a.calculateAbsenceCalendar({...base,roster:rota,attendance:[{date:"2026-11-03",status:"absent"}]});
assert.equal(r.absentDates.length,10,"Recorded absent not double counted");
r=a.calculateAbsenceCalendar({...base,roster:rota,attendance:[{date:"2026-11-03",status:"half_day"}]});
assert.equal(r.absentDates.length,9,"Half day not a full absence");

r=a.calculateAbsenceCalendar({...base,approvedLeaves:[
 {start_date:"2026-11-10",end_date:"2026-11-10",leave_type:"annual",is_paid:1},
 {start_date:"2026-11-11",end_date:"2026-11-11",leave_type:"unpaid",is_paid:0},
]});
assert.deepEqual(r.paidLeaveDates,["2026-11-10"],"Paid leave remains distinct");
assert.deepEqual(r.unpaidLeaveDates,["2026-11-11"],"Unpaid leave remains distinct");

r=a.calculateAbsenceCalendar({...base,roster:rota,reviews:[
 {date:"2026-11-03",decision:"present",reason:"Verified with supervisor",reviewed_by:2,reviewed_at:"2026-11-12"},
 {date:"2026-11-04",decision:"absent",reason:"No verified attendance",reviewed_by:2,reviewed_at:"2026-11-12"},
]});
assert.ok(r.presentDates.includes("2026-11-03"),"HR-reviewed Present affects classification only");
assert.ok(!r.absentDates.includes("2026-11-03"),"Reviewed Present is not deducted as Absent");
assert.ok(r.absentDates.includes("2026-11-04"),"HR-reviewed Absent remains in payroll absence count");
assert.deepEqual(r.reviewedPresentDates,["2026-11-03"]);
assert.deepEqual(r.reviewedAbsentDates,["2026-11-04"]);

r=a.calculateAbsenceCalendar({...base,roster:rota,attendance:[{date:"2026-11-05",status:"leave"}]});
assert.ok(r.unverifiedDates.includes("2026-11-05"),"Unmatched leave status requires review, not automatic absence");
assert.ok(!r.absentDates.includes("2026-11-05"));
r=a.calculateAbsenceCalendar({...base,roster:rota,attendance:[{date:"2026-11-05",status:"unknown"}],reviews:[
 {date:"2026-11-05",decision:"absent",reason:"Verified no attendance",reviewed_by:2,reviewed_at:"2026-11-12"}
]});
assert.ok(r.absentDates.includes("2026-11-05"),"HR-reviewed unknown attendance is classified as Absent");
assert.ok(r.reviewedAbsentDates.includes("2026-11-05"));

const reviewApi=readFileSync(new URL("../app/routes/api.hrm.attendance-report.tsx",import.meta.url),"utf8");
assert.match(reviewApi,/isSameOrigin\(request\)/,"HR review is same-origin protected");
assert.match(reviewApi,/hrm\.weekly_off\.manage/,"HR review requires the management permission");
assert.match(reviewApi,/payrollLock/,"Generated payroll locks attendance review");
assert.match(reviewApi,/Number\(punches\?\.total\|\|0\)>0\|\|!!attendance\?\.check_in\|\|!!attendance\?\.check_out/,"Any stored punch evidence prevents an Absent override");
assert.match(reviewApi,/offOnDate\(date,roster\.results\)/,"Scheduled days off cannot be marked Absent");
assert.match(reviewApi,/env\.DB\.batch\(\[/,"Review record and audit event are written atomically");
assert.match(reviewApi,/hrm\.attendance\.review\.created/);
assert.doesNotMatch(reviewApi,/UPDATE employee_attendance/,"HR review must preserve original attendance evidence");
const payrollApi=readFileSync(new URL("../app/routes/api.hrm.payroll.tsx",import.meta.url),"utf8");
assert.match(payrollApi,/hrm\.payroll\.draft\.generated/,"New pending payroll drafts have audit events");
assert.match(payrollApi,/WHERE changes\(\)=1/,"Duplicate draft runs do not create duplicate audit events");
const reviewUi=readFileSync(new URL("../app/routes/hrm-attendance-report.tsx",import.meta.url),"utf8");
assert.match(reviewUi,/saveDayReview/);
assert.match(reviewUi,/Choose Present \/ Absent/);
assert.match(reviewUi,/Missing \/ Unverified/);
assert.match(reviewApi,/\["absent","unknown","missing","unverified","pending"\]\.includes\(status\)/,"Recorded missing punch days expose HR review controls");
console.log("HRM absence calendar tests: PASS");
