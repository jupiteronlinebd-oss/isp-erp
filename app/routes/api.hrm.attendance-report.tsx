import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {offOnDate,scheduledOffDates,rosterCoversMonth,type WeeklyRoster} from "../lib/hrm-weekly-off";
import {loadAbsenceCalendars} from "../lib/hrm-absence-calendar.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const validMonth=(s:string)=>/^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
const cell=(v:unknown)=>{const x=String(v??"");return '"'+(/^[\s]*[=+@-]/.test(x)?"'"+x:x).replaceAll('"','""')+'"';};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 const dashboardSelf=new URL(request.url).searchParams.get("scope")==="self";
 if(dashboardSelf){
  if(!admin(s)&&!hasPermission(s,"hrm.attendance.self")&&!hasPermission(s,"hrm.attendance.report"))return json({success:false,error:"Attendance view permission required"},403);
  const monthSelf=new URL(request.url).searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
  if(!validMonth(monthSelf))return json({success:false,error:"Invalid report month"},400);
  const {results}=await env.DB.prepare("SELECT date,status,work_hours,overtime_hours,break_minutes FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=?").bind(s.staffId,monthSelf).all<{date:string;status:string;work_hours:number;overtime_hours:number;break_minutes:number|null}>();
  const roster=await env.DB.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id=? AND effective_from<=? ORDER BY effective_from DESC").bind(s.staffId,monthSelf+"-31").all<WeeklyRoster>();
  const summary=(results||[]).reduce((v,r)=>({staff:1,present:v.present+Number(["present","late","half_day"].includes(String(r.status).toLowerCase())),absent:v.absent+Number(String(r.status).toLowerCase()==="absent"&&!offOnDate(r.date,roster.results||[])),late:v.late+Number(String(r.status).toLowerCase()==="late"),hours:v.hours+Number(r.work_hours||0),overtime:v.overtime+Number(r.overtime_hours||0),lunchMinutes:v.lunchMinutes+Number(r.break_minutes||0),lunchDays:v.lunchDays+Number(Number(r.break_minutes||0)>0)}),{staff:1,present:0,absent:0,late:0,hours:0,overtime:0,lunchMinutes:0,lunchDays:0});
  const staffInfo=await env.DB.prepare("SELECT id,hire_date FROM staff WHERE id=?").bind(s.staffId).first<{id:number;hire_date:string|null}>();
  const calendar=(await loadAbsenceCalendars(env.DB,monthSelf,new Date(Date.now()+6*3600000).toISOString().slice(0,10),[{id:s.staffId,hire_date:staffInfo?.hire_date||null}])).get(s.staffId);
  return json({success:true,scope:"self",month:monthSelf,summary:{...summary,absent:calendar?.absentDates.length||0,unconfigured:calendar?.unconfiguredDates.length||0},note:"Only past completed scheduled workdays can become automatically absent. Unconfigured rota days require HR review."});
 }
 if(!admin(s)&&!hasPermission(s,"hrm.attendance.report"))return json({success:false,error:"HR attendance report permission required"},403);
 const url=new URL(request.url),month=url.searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
 if(!validMonth(month))return json({success:false,error:"Invalid report month"},400);
 const requestedStaff=url.searchParams.get("staff_id");
 if(requestedStaff!==null){
  const staffId=Number(requestedStaff);
  if(!Number.isSafeInteger(staffId)||staffId<=0)return json({success:false,error:"Invalid staff ID"},400);
  if(url.searchParams.has("format"))return json({success:false,error:"Detail export is unavailable"},400);
  const authorized=await env.DB.prepare(`SELECT s.id,s.name,s.email AS staff_username,s.department,s.hire_date FROM staff s WHERE s.id=? AND s.is_active=1
   AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
    ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id)
    WHERE member.staff_id=s.id AND viewer.staff_id=?))`).bind(staffId,admin(s)?1:0,s.staffId).first<{id:number;name:string;staff_username:string;department:string|null;hire_date:string|null}>();
  if(!authorized)return json({success:false,error:"Staff not found in your authorized scope"},404);
  const detail=await env.DB.prepare(`SELECT a.date,a.status,a.check_in,a.check_out,a.work_hours,a.overtime_hours,a.notes,a.break_minutes,
 (SELECT e.source FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='check_in' AND e.processing_status='processed' ORDER BY e.occurred_at ASC,e.id ASC LIMIT 1) AS check_in_source,
 (SELECT e.source FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='check_out' AND e.processing_status='processed' ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1) AS check_out_source,
 (SELECT e.occurred_at FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='break_start' AND e.processing_status='processed' ORDER BY e.occurred_at ASC,e.id ASC LIMIT 1) AS lunch_out,
 (SELECT e.occurred_at FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='break_end' AND e.processing_status='processed' ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1) AS lunch_in
 FROM employee_attendance a WHERE a.staff_id=? AND substr(a.date,1,7)=? ORDER BY a.date DESC LIMIT 31`).bind(staffId,month).all();
  const calendar=(await loadAbsenceCalendars(env.DB,month,new Date(Date.now()+6*3600000).toISOString().slice(0,10),[{id:staffId,hire_date:authorized.hire_date}])).get(staffId);
  const virtual=(calendar?[
   ...calendar.absentDates.map(date=>({date,status:"Absent (calculated)",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Past scheduled working day with no verified attendance; calculated only, not written to DB"})),
   ...calendar.scheduledOffDates.map(date=>({date,status:"Weekly Off",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Scheduled weekly off; not Absent"})),
   ...calendar.leaveDates.map(date=>({date,status:"Approved Leave",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Approved leave; not Absent"})),
   ...calendar.holidayDates.map(date=>({date,status:"Holiday",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Company/branch holiday; not Absent"}))
  ]:[]);
  const recorded=new Set((detail.results||[]).map(d=>String(d.date)));
  const records=[...(detail.results||[]),...virtual.filter(d=>!recorded.has(d.date))].sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  return json({success:true,month,staff:authorized,records,unconfigured_dates:calendar?.unconfiguredDates||[],note:"Calculated daily statuses do not create or alter payroll or attendance records."});
 }
 const isAdmin=admin(s);
 // Non-admin HR can only review staff sharing their explicitly assigned Branch / POP scope.
 const query=`SELECT s.id AS staff_id,s.name AS staff_name,s.email AS staff_username,s.department,s.hire_date,
 COUNT(CASE WHEN lower(e.status) IN ('present','late','half_day') THEN 1 END) AS present_days,
 COUNT(CASE WHEN lower(e.status)='absent' THEN 1 END) AS absent_days,
 COUNT(CASE WHEN lower(e.status)='late' THEN 1 END) AS late_days,
 COALESCE(SUM(e.work_hours),0) AS work_hours,COALESCE(SUM(e.overtime_hours),0) AS overtime_hours,
 COALESCE(SUM(e.break_minutes),0) AS lunch_minutes,COUNT(CASE WHEN e.break_minutes>0 THEN 1 END) AS lunch_days,
 COUNT(e.id) AS recorded_days
 FROM staff s LEFT JOIN employee_attendance e ON e.staff_id=s.id AND substr(e.date,1,7)=?
 WHERE s.is_active=1 AND (?=1 OR EXISTS (
 SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
 ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id)
 WHERE member.staff_id=s.id AND viewer.staff_id=?))
 GROUP BY s.id,s.name,s.email,s.department,s.hire_date ORDER BY s.name,s.id LIMIT 1000`;
 const {results}=await env.DB.prepare(query).bind(month,isAdmin?1:0,s.staffId).all<any>();
 const [rosters,absenceRecords,dayRecords,workRule]=await Promise.all([
  env.DB.prepare("SELECT r.staff_id,r.weekday,r.effective_from FROM hrm_weekly_off_roster r JOIN staff s ON s.id=r.staff_id WHERE r.effective_from<=? AND s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))").bind(month+"-31",isAdmin?1:0,s.staffId).all<WeeklyRoster>(),
  env.DB.prepare("SELECT e.staff_id,e.date FROM employee_attendance e JOIN staff s ON s.id=e.staff_id WHERE substr(e.date,1,7)=? AND lower(e.status)='absent' AND s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))").bind(month,isAdmin?1:0,s.staffId).all<{staff_id:number;date:string}>(),
  env.DB.prepare("SELECT e.staff_id,e.date,e.status,e.work_hours,e.check_in,e.check_out FROM employee_attendance e JOIN staff s ON s.id=e.staff_id WHERE substr(e.date,1,7)=? AND s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))").bind(month,isAdmin?1:0,s.staffId).all<{staff_id:number;date:string;status:string;work_hours:number;check_in:string|null;check_out:string|null}>(),
  env.DB.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>()
 ]);
 const standard=Math.max(1,Number(workRule?.standard_work_hours||8));
 const calendarMap=await loadAbsenceCalendars(env.DB,month,new Date(Date.now()+6*3600000).toISOString().slice(0,10),(results||[]).map(r=>({id:Number(r.staff_id),hire_date:r.hire_date||null})));
 const scopedRows=(results||[]).map((r:any)=>{
  const history=(rosters.results||[]).filter(v=>v.staff_id===r.staff_id);
  const offDates=scheduledOffDates(month,history);
  const days=(dayRecords.results||[]).filter(v=>v.staff_id===r.staff_id);
  const worked=days.filter(v=>offDates.includes(v.date)&&["present","late"].includes(String(v.status).toLowerCase())&&!!v.check_in&&!!v.check_out&&Number(v.work_hours)>=standard);
  const calendar=calendarMap.get(Number(r.staff_id));
  return {...r,absent_days:calendar?.absentDates.length||0,unconfigured_days:calendar?.unconfiguredDates.length||0,weekly_off_days:rosterCoversMonth(month,history)?offDates.length:4,weekly_off_worked:worked.length};
 });
 const summary=scopedRows.reduce((v:any,r:any)=>({staff:v.staff+1,present:v.present+Number(r.present_days||0),absent:v.absent+Number(r.absent_days||0),unconfigured:v.unconfigured+Number(r.unconfigured_days||0),late:v.late+Number(r.late_days||0),hours:v.hours+Number(r.work_hours||0),overtime:v.overtime+Number(r.overtime_hours||0),lunchMinutes:v.lunchMinutes+Number(r.lunch_minutes||0),lunchDays:v.lunchDays+Number(r.lunch_days||0)}),{staff:0,present:0,absent:0,unconfigured:0,late:0,hours:0,overtime:0,lunchMinutes:0,lunchDays:0});
 if(url.searchParams.get("format")==="csv"){
  if(!isAdmin&&!hasPermission(s,"hrm.attendance.export"))return json({success:false,error:"Attendance export permission required"},403);
  const fields=["Staff ID","Staff","Department","Recorded days","Present","Absent","Needs Roster Review","Late","Work hours","Overtime hours","Weekly off days","Weekly off worked"];
  const rows=scopedRows.map((r:any)=>[r.staff_id,r.staff_name,r.department,r.recorded_days,r.present_days,r.absent_days,r.unconfigured_days,r.late_days,r.work_hours,r.overtime_hours,r.weekly_off_days,r.weekly_off_worked]);
  const csv=[fields,...rows].map(row=>row.map(cell).join(",")).join("\r\n");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.attendance.export','hrm','attendance_month',?,?)").bind(s.staffId,month,JSON.stringify({staff:rows.length})).run();
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-HRM-Attendance-'+month+'.csv"',"Cache-Control":"private, no-store"}});
 }
 return json({success:true,month,records:scopedRows,summary,canTrack:isAdmin||hasPermission(s,"hrm.attendance.tracking.view"),canExport:isAdmin||hasPermission(s,"hrm.attendance.export"),note:"Past completed workdays without attendance count as Absent only after a staff weekly-off roster is active, excluding approved leave, holidays and employment gaps. Pre-roster dates are Needs Review, not silently Absent. The current day is never marked Absent."});
}
