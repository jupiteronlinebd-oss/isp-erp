import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {monthlyWorkingDays,type WeeklyRoster} from "../lib/hrm-weekly-off";
import {hrmWorkDate} from "../lib/hrm-punch-state";
import {readHrmTimeZone} from "../lib/hrm-attendance-reconcile.server";
import {calculateConfiguredPayroll,missingPayrollSchema,parseStoredPayrollPolicy,payrollInstant,payrollMoney,payrollShiftWindow,type ShiftBreak,type VerifiedShift} from "../lib/hrm-configurable-payroll";
import {loadAbsenceCalendars} from "../lib/hrm-absence-calendar.server";
function allowed(session:any, permission:string){return session.role==="admin"||session.role==="super_admin"||hasPermission(session,permission);}
function validMonth(value:unknown):value is string{return typeof value==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(value);}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.payroll.view"))return Response.json({success:false,error:"HRM payroll view permission required"},{status:403});
 const month=new URL(request.url).searchParams.get("month");
 if(!validMonth(month))return Response.json({success:false,error:"A valid payroll month (YYYY-MM) is required."},{status:400});
 const read=(breakdown:boolean)=>env.DB.prepare(`SELECT p.id,p.staff_id,s.name AS staff_name,p.month,p.basic_salary,p.overtime_pay,p.deductions,p.bonus,p.net_salary,p.status,p.present_days,p.absent_days,p.overtime_hours,p.generated_at,
 ${breakdown?"c.absent_deduction,c.late_deduction,c.advance_deduction,":""}
 (SELECT COUNT(DISTINCT substr(e.occurred_at,1,10)) FROM hrm_attendance_events e WHERE e.staff_id=p.staff_id AND substr(e.occurred_at,1,7)=p.month AND e.processing_status='processed' AND e.source='Mobile GPS') AS mobile_days,
 (SELECT COUNT(DISTINCT substr(e.occurred_at,1,10)) FROM hrm_attendance_events e WHERE e.staff_id=p.staff_id AND substr(e.occurred_at,1,7)=p.month AND e.processing_status='processed' AND e.source IN ('ZKTeco','Hikvision')) AS device_days,
 (SELECT COUNT(DISTINCT substr(m.occurred_at,1,10)) FROM hrm_attendance_events m WHERE m.staff_id=p.staff_id AND m.processing_status='processed' AND m.source='Mobile GPS' AND substr(m.occurred_at,1,7)=p.month AND EXISTS(SELECT 1 FROM hrm_attendance_events d WHERE d.staff_id=m.staff_id AND d.processing_status='processed' AND d.source IN ('ZKTeco','Hikvision') AND substr(d.occurred_at,1,10)=substr(m.occurred_at,1,10))) AS mixed_days
 FROM payroll p JOIN staff s ON s.id=p.staff_id ${breakdown?"LEFT JOIN hrm_payroll_calculations c ON c.payroll_id=p.id":" "} WHERE p.month=? AND (?=1 OR EXISTS(
 SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
 ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
 WHERE member.staff_id=p.staff_id AND viewer.staff_id=?
 )) ORDER BY s.name`).bind(month,session.role==="admin"||session.role==="super_admin"?1:0,session.staffId).all();
 let migrated=true;
 const {results}=await read(true).catch(error=>{if(!missingPayrollSchema(error,"hrm_payroll_calculations"))throw error;migrated=false;return read(false);});
 const canRecordAdvance=migrated&&allowed(session,"hrm.payroll.generate")&&allowed(session,"hrm.payroll.rules.manage");
 const advanceStaff=canRecordAdvance?(await env.DB.prepare("SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND "+staffScope+" ORDER BY s.name,s.id LIMIT 1000").bind(session.role==="admin"||session.role==="super_admin"?1:0,session.staffId).all()).results||[]:[];
 return Response.json({success:true,payroll:results||[],canRecordAdvance,advanceStaff},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.payroll.generate"))return Response.json({success:false,error:"HRM payroll generation permission required"},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 const month=body?.month;if(!validMonth(month))return reply({success:false,error:"A valid payroll month (YYYY-MM) is required."},400);
 const broad=session.role==="admin"||session.role==="super_admin"?1:0;
 const [year,monthNumber]=month.split("-").map(Number);
 const periodStart=month+"-01",periodEnd=new Date(Date.UTC(year,monthNumber,0)).toISOString().slice(0,10);
 try{
  const zone=await readHrmTimeZone(env.DB),today=hrmWorkDate(Date.now(),zone);
  if(body.operation==="record_advance"){
   if(!allowed(session,"hrm.payroll.rules.manage"))return reply({success:false,error:"Advance recording permission required"},403);
   const staffId=body.staff_id,amount=body.amount,reference=typeof body.external_reference==="string"?body.external_reference.trim():"",paid=body.paid_date;
   if(!Number.isSafeInteger(staffId)||staffId<1||typeof amount!=="number"||!Number.isFinite(amount)||amount<=0||amount>1e9||payrollMoney(amount)!==amount||!validDay(paid)||paid>today||paid>periodEnd||reference.length<4||reference.length>120||/[\u0000-\u001f\u007f]/.test(reference))return reply({success:false,error:"Provide the employee, recovery month, exact paid amount, paid date, and a unique external payment reference."},400);
   const minor=Math.round(amount*100);
   const [recorded]=await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO hrm_salary_advances(staff_id,recovery_month,amount_minor,external_reference,paid_date,recorded_by) SELECT s.id,?,?,?,?,? FROM staff s WHERE s.id=? AND s.is_active=1 AND ${staffScope} AND NOT EXISTS(SELECT 1 FROM payroll WHERE staff_id=s.id AND month=?)`).bind(month,minor,reference,paid,session.staffId,staffId,broad,session.staffId,month),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'hrm.payroll.advance.recorded','hrm','staff',?,? WHERE changes()=1").bind(session.staffId,String(staffId),JSON.stringify({recovery_month:month,amount_minor:minor,paid_date:paid,external_reference:reference}))
   ]);
   if(Number(recorded.meta?.changes||0)!==1)return reply({success:false,error:"Advance already recorded, employee outside scope, or salary sheet already generated for the recovery month."},409);
   return reply({success:true,message:"Previously paid advance recorded. This did not send or record a new payment."});
  }
  if(body.operation&&body.operation!=="generate")return reply({success:false,error:"Unknown payroll operation"},400);
  if(today<=periodEnd)return reply({success:false,error:"Generate salary only after the selected month ends in the tenant timezone."},409);
  const rule=await env.DB.prepare("SELECT id,monthly_working_days,standard_work_hours,overtime_multiplier,absent_deduction_enabled,late_grace_minutes,calculation_policy_json FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 ORDER BY id LIMIT 1").first<Rule>();
  if(!rule)return reply({success:false,error:"Configure an active payroll rule before generating salary."},409);
  const policy=parseStoredPayrollPolicy(rule.calculation_policy_json);
  const workHours=Number(rule.standard_work_hours),multiplier=Number(rule.overtime_multiplier),grace=Number(rule.late_grace_minutes),workingDays=Number(rule.monthly_working_days);
  if(!Number.isFinite(workHours)||workHours<=0||workHours>24||!Number.isFinite(multiplier)||multiplier<1||multiplier>5||
     !Number.isInteger(grace)||grace<0||grace>240||!Number.isInteger(workingDays)||workingDays<1||workingDays>31)return reply({success:false,error:"Review the saved payroll rule values before generating salary."},409);
  const {results}=await env.DB.prepare(`WITH period(month,start_day,end_day) AS (VALUES(?,?,?))
   SELECT s.id,s.salary,s.hire_date,s.is_active,(${continuingEmployment}) AS continuing_employment
   FROM staff s CROSS JOIN period WHERE ${staffScope} AND (
    (s.is_active=1 AND (s.hire_date IS NULL OR s.hire_date='' OR s.hire_date<=period.end_day))
    OR EXISTS(SELECT 1 FROM payroll existing WHERE existing.staff_id=s.id AND existing.month=period.month)
    OR EXISTS(SELECT 1 FROM hrm_employment_periods e WHERE e.staff_id=s.id
     AND e.start_date<=period.end_day AND (e.end_date IS NULL OR e.end_date>=period.start_day))
    OR EXISTS(SELECT 1 FROM employee_attendance d WHERE d.staff_id=s.id AND d.date BETWEEN period.start_day AND period.end_day
     AND (trim(COALESCE(d.check_in,''))<>'' OR lower(trim(d.status)) IN ('present','late')))
   ) ORDER BY s.id`).bind(month,periodStart,periodEnd,broad,session.staffId)
   .all<{id:number;salary:number;hire_date:string|null;is_active:number;continuing_employment:number}>();
  let created=0,existing=0,skippedNeedsRoster=0,needsReview=0,failed=0;
  const reviews:{staffId:number;reason:string}[]=[];
  const pendingReview=(staffId:number,reason:string)=>{needsReview++;if(reviews.length<50)reviews.push({staffId,reason});};
  const scopedStaff=results||[];
  for(let index=0;index<scopedStaff.length;index+=70){
   const batch=scopedStaff.slice(index,index+70),batchIds=batch.map(r=>r.id),placeholders=batchIds.map(()=>"?").join(",");
   const previous=await env.DB.prepare("SELECT staff_id FROM payroll WHERE month=? AND staff_id IN ("+placeholders+")")
    .bind(month,...batchIds).all<{staff_id:number}>();
   const prior=new Set((previous.results||[]).map(r=>r.staff_id));
   const group=batch.filter(row=>{
    if(prior.has(row.id)){existing++;return false;}
    if(row.is_active!==1){pendingReview(row.id,"Inactive account with employment or attendance in this month; review with HR before calculating pay.");return false;}
    if(row.continuing_employment!==1){
     pendingReview(row.id,"Exit or rehire affects this salary month; review employment dates and pay with HR.");return false;
    }
    if(row.hire_date&&row.hire_date>periodEnd){
     pendingReview(row.id,"Attendance or employment evidence precedes the recorded hire date; review with HR.");return false;
    }
    return true;
   });
   if(!group.length)continue;
   const ids=group.map(r=>r.id),q=ids.map(()=>"?").join(",");
   const [calendars,attendance,rosters,advances]=await Promise.all([
    loadAbsenceCalendars(env.DB,month,today,group,policy?.weeklyOffs),
    env.DB.prepare("SELECT staff_id,date,check_in,check_out,status,work_hours,break_minutes,overtime_hours FROM employee_attendance WHERE staff_id IN ("+q+") AND date BETWEEN ? AND ?").bind(...ids,periodStart,periodEnd).all<VerifiedShift&{staff_id:number;overtime_hours:number}>(),
    policy?Promise.resolve({results:[] as WeeklyRoster[]}):env.DB.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id IN ("+q+") AND effective_from<=?").bind(...ids,periodEnd).all<WeeklyRoster>(),
    env.DB.prepare("SELECT id,staff_id,amount_minor FROM hrm_salary_advances WHERE recovery_month=? AND staff_id IN ("+q+") ORDER BY id").bind(month,...ids).all<{id:number;staff_id:number;amount_minor:number}>()
   ]);
   for(const row of group){
    const calendar=calendars.get(row.id);if(!calendar){pendingReview(row.id,"Attendance calendar unavailable");continue;}
    if(calendar.unconfiguredDates.length){skippedNeedsRoster++;continue;}
    if(calendar.unverifiedDates.length){pendingReview(row.id,"Attendance needs HR review");continue;}
    const daily=(attendance.results||[]).filter(a=>a.staff_id===row.id&&calendar.presentDates.includes(a.date));
    const shifts=daily.filter(a=>Boolean(a.check_in||a.check_out));
    if(shifts.some(a=>!a.check_in||!a.check_out)){pendingReview(row.id,"Incomplete attendance shift");continue;}
    const paid=(advances.results||[]).filter(a=>a.staff_id===row.id),advanceMinor=paid.reduce((n,a)=>n+Number(a.amount_minor),0);
    if(!Number.isSafeInteger(advanceMinor)||advanceMinor<0){pendingReview(row.id,"Invalid advance balance");continue;}
    const salary=payrollMoney(Number(row.salary||0));
    if(!Number.isFinite(salary)||salary<0){pendingReview(row.id,"Invalid basic salary");continue;}
    const absent=calendar.absentDates.length,present=calendar.presentDates.length;
    let calc:{overtimePay:number;bonus:number;deductions:number;net:number;overtimeHours:number;lateDeduction:number;absentDeduction:number;advanceDeduction:number};
    let snapshot:Record<string,unknown>;
    if(policy){
     const breakDays=shifts.filter(a=>{
      if(!(Number(a.break_minutes)>0))return false;
      const window=payrollShiftWindow(a.date,policy,zone),checkout=payrollInstant(a.check_out);
      return window!==null&&checkout!==null&&checkout>window.end;
     });
     const breaksByDate=new Map<string,ShiftBreak[]>();
     for(const day of breakDays)breaksByDate.set(day.date,await shiftBreaks(env.DB,row.id,day));
     const calculation=calculateConfiguredPayroll({basic:salary,advances:advanceMinor/100,workingDays,standardHours:workHours,overtimeMultiplier:multiplier,graceMinutes:grace,absentDeduction:rule.absent_deduction_enabled!==0,
       policy,timeZone:zone,absentDays:absent,unpaidLeaveDays:calendar.unpaidLeaveDates.length,presentDays:present,dutyDates:new Set(calendar.holidayDutyDates),shifts,breaksByDate});
     if(!calculation.ok){pendingReview(row.id,calculation.reason);continue;}
     calc=calculation;snapshot={policy,zone,workingDays,workHours,multiplier,grace,absentEnabled:rule.absent_deduction_enabled,lateDays:calculation.lateDays,lateGroups:calculation.lateGroups,holidayDuties:calculation.holidayDuties,unpaidLeaveDays:calculation.unpaidLeaveDays};
    }else{
     // Existing tenant without the new shift configuration keeps its previous
     // four-off denominator and verified recorded overtime calculation.
     const legacyDays=monthlyWorkingDays(month,(rosters.results||[]).filter(r=>r.staff_id===row.id),4);
     const overtimeHours=shifts.reduce((sum,a)=>sum+Math.max(0,Number(a.overtime_hours||0)),0);
     const overtimePay=payrollMoney(salary/(legacyDays*workHours)*overtimeHours*multiplier);
     const absentDeduction=payrollMoney(rule.absent_deduction_enabled===0?0:(salary/legacyDays)*absent);
     const beforeAdvance=payrollMoney(Math.max(0,salary+overtimePay-absentDeduction));
     if(advanceMinor/100>beforeAdvance){pendingReview(row.id,"Advance recovery exceeds payable salary; review with payroll");continue;}
     calc={overtimePay,bonus:0,deductions:absentDeduction,net:payrollMoney(beforeAdvance-advanceMinor/100),overtimeHours,lateDeduction:0,absentDeduction,advanceDeduction:advanceMinor/100};
     snapshot={legacy:true,zone,workingDays:legacyDays,workHours,multiplier};
    }
    const detail=JSON.stringify({...snapshot,advanceIds:paid.map(a=>a.id)});
    try{
     const [saved]=await env.DB.batch([
      env.DB.prepare(`WITH period(start_day,end_day) AS (VALUES(?,?))
       INSERT OR IGNORE INTO payroll(staff_id,month,basic_salary,overtime_pay,deductions,bonus,net_salary,status,period_start,period_end,present_days,absent_days,overtime_hours,generated_at,generated_by)
       SELECT s.id,?,?,?,?,?,?,'pending',?,?,?,?,?,datetime('now'),? FROM staff s CROSS JOIN period
       WHERE s.id=? AND s.is_active=1 AND COALESCE(s.salary,0)=? AND s.hire_date IS ? AND ${staffScope} AND ${continuingEmployment}
       AND (SELECT COALESCE(SUM(amount_minor),0) FROM hrm_salary_advances WHERE staff_id=s.id AND recovery_month=?)=?
       AND EXISTS(SELECT 1 FROM hrm_payroll_rules WHERE id=? AND is_default=1 AND is_active=1 AND calculation_policy_json IS ? AND monthly_working_days=? AND standard_work_hours=? AND overtime_multiplier=? AND late_grace_minutes=? AND absent_deduction_enabled=?)`)
       .bind(periodStart,periodEnd,month,salary,calc.overtimePay,calc.deductions,calc.bonus,calc.net,periodStart,periodEnd,present,absent,calc.overtimeHours,session.staffId,row.id,Number(row.salary||0),row.hire_date,broad,session.staffId,month,advanceMinor,rule.id,rule.calculation_policy_json,workingDays,workHours,multiplier,grace,rule.absent_deduction_enabled),
      env.DB.prepare("INSERT INTO hrm_payroll_calculations(payroll_id,absent_deduction,late_deduction,advance_deduction,inputs_json) SELECT id,?,?,?,? FROM payroll WHERE staff_id=? AND month=? AND changes()=1").bind(calc.absentDeduction,calc.lateDeduction,calc.advanceDeduction,detail,row.id,month),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'hrm.payroll.draft.generated','hrm','payroll',?,NULL,? WHERE changes()=1").bind(session.staffId,String(row.id),JSON.stringify({month,status:"pending",basic_salary:salary,...calc,present_days:present,absent_days:absent,...snapshot,advanceIds:paid.map(a=>a.id)}))
     ]);
     if(Number(saved.meta?.changes||0)===1)created++;
     else if(await env.DB.prepare("SELECT p.id FROM payroll p JOIN staff s ON s.id=p.staff_id WHERE p.staff_id=? AND p.month=? AND "+staffScope).bind(row.id,month,broad,session.staffId).first())existing++;
     else pendingReview(row.id,"Staff, advance or payroll settings changed while generating; refresh and retry");
    }catch{failed++;}
   }
  }
  return reply({success:true,message:"Salary sheet run finished. Existing payroll was not modified; independent approval and payment remain separate.",created,existing,skippedNeedsRoster,needsReview,reviews,failed,month});
 }catch{return reply({success:false,error:"Salary generation could not finish. Existing payroll was not overwritten. Reload the sheet before retrying."},503);}
}
const staffScope=`(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
 ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
 WHERE member.staff_id=s.id AND viewer.staff_id=?))`;
// Preserve the ordinary first-hire path. A closed episode touching this month
// or a rehire after its start needs a historical salary basis, not today's rate.
const continuingEmployment=`(
 NOT EXISTS (SELECT 1 FROM hrm_employment_periods e WHERE e.staff_id=s.id AND e.end_date IS NOT NULL AND e.start_date<=period.end_day)
 OR (
  1=(SELECT COUNT(*) FROM hrm_employment_periods e WHERE e.staff_id=s.id AND e.end_date IS NULL AND e.start_date<=period.start_day)
  AND NOT EXISTS(SELECT 1 FROM hrm_employment_periods e WHERE e.staff_id=s.id AND e.end_date IS NOT NULL
    AND e.start_date<=period.end_day AND e.end_date>=period.start_day)
 ))`;
type Rule={id:number;monthly_working_days:number;standard_work_hours:number;overtime_multiplier:number;absent_deduction_enabled:number;late_grace_minutes:number;calculation_policy_json:string|null};
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
function validDay(value:unknown):value is string{
 if(typeof value!=="string"||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return false;
 const n=Date.parse(value+"T00:00:00Z");return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===value;
}
async function shiftBreaks(db:D1Database,staffId:number,shift:VerifiedShift):Promise<ShiftBreak[]>{
 const a=payrollInstant(shift.check_in),b=payrollInstant(shift.check_out);if(a===null||b===null)return [];
 const events=await db.prepare("SELECT occurred_at,punch_type FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND punch_type IN ('break_start','break_end') AND occurred_at>=? AND occurred_at<=? ORDER BY occurred_at,id")
   .bind(staffId,new Date(a-86400000).toISOString().slice(0,10),new Date(b+86400000).toISOString().slice(0,10)+"T23:59:59").all<{occurred_at:string;punch_type:string}>();
 const stamps=(events.results||[]).flatMap(p=>{const time=payrollInstant(p.occurred_at);return time!==null&&time>=a&&time<=b?[{time,type:p.punch_type}]:[];}).sort((v,w)=>v.time-w.time);
 const result:ShiftBreak[]=[];let start:number|null=null;
 for(const p of stamps){
  if(p.type==="break_start"){if(start===null)start=p.time;}
  else if(start!==null&&p.time>start){result.push({start,end:p.time});start=null;}
 }
 return result;
}
