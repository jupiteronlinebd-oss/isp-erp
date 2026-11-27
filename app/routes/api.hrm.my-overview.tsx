import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {loadAbsenceCalendars} from "../lib/hrm-absence-calendar.server";
import {monthlyWorkingDays,scheduledOffDates,type WeeklyRoster} from "../lib/hrm-weekly-off";
import {readHrmTimeZone} from "../lib/hrm-attendance-reconcile.server";
import {hrmWorkDate} from "../lib/hrm-punch-state";
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{"Cache-Control":"private, no-store"}});
const validMonth=(value:string)=>/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(value);
async function readOverview({request,context}:LoaderFunctionArgs){
 if(!["GET","HEAD"].includes(request.method))return json({success:false,error:"Method not allowed"},405);
 const env=context.cloudflare.env as AuthEnv;
 const s=await getStaffSession(env,request,false,{throwOnError:true});
 if(!s)return json({success:false,error:"Authentication required"},401);
 const isAdmin=s.role==="admin"||s.role==="super_admin";
 if(!isAdmin&&!hasPermission(s,"hrm.attendance.self"))return json({success:false,error:"Own attendance permission required"},403);
 const timezone=await readHrmTimeZone(env.DB),url=new URL(request.url),today=hrmWorkDate(Date.now(),timezone),month=url.searchParams.get("month")||today.slice(0,7);
 if(!validMonth(month))return json({success:false,error:"Invalid month (YYYY-MM)"},400);
 const staffId=s.staffId; // NEVER accept staff_id from client; this endpoint is self-only.
 const canViewWeeklyOff=isAdmin||hasPermission(s,"hrm.weekly_off.self");
 const [person,attendance,roster,calendarMap,salary]=await Promise.all([
  env.DB.prepare("SELECT id,name,hire_date FROM staff WHERE id=? AND is_active=1 LIMIT 1").bind(staffId).first<{id:number;name:string;hire_date:string|null}>(),
  env.DB.prepare("SELECT date,status,check_in,check_out,work_hours,overtime_hours,break_minutes FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=? ORDER BY date DESC").bind(staffId,month).all<{date:string;status:string;check_in:string|null;check_out:string|null;work_hours:number; overtime_hours:number;break_minutes:number|null}>(),
  env.DB.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id=? AND effective_from<=? ORDER BY effective_from DESC").bind(staffId,month+"-31").all<WeeklyRoster>(),
  env.DB.prepare("SELECT id,hire_date FROM staff WHERE id=? AND is_active=1").bind(staffId).first<{id:number;hire_date:string|null}>().then(v=>loadAbsenceCalendars(env.DB,month,today,v?[{id:v.id,hire_date:v.hire_date}]:[])),
  isAdmin||hasPermission(s,"hrm.payroll.payslip.self")?
   env.DB.prepare("SELECT id,month,net_salary,status,paid_date FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') ORDER BY id DESC LIMIT 1").bind(staffId,month).first<{id:number;month:string;net_salary:number;status:string;paid_date:string|null}>()
   :Promise.resolve(null)
 ]);
 if(!person)return json({success:false,error:"Staff record unavailable"},404);
 const history=roster.results||[],offDates=scheduledOffDates(month,history),calendar=calendarMap.get(staffId);
 const days=new Map((attendance.results||[]).map(r=>[r.date,r] as const));
 const types=new Map<string,string>();
 for(const date of calendar?.absentDates||[])types.set(date,"Absent");
 for(const date of calendar?.unconfiguredDates||[])types.set(date,"Needs Roster");
 for(const date of calendar?.leaveDates||[])types.set(date,"Approved Leave");
 for(const date of calendar?.holidayDates||[])types.set(date,"Holiday");
 if(canViewWeeklyOff)for(const date of offDates)types.set(date,"Weekly Off");
 for(const row of attendance.results||[])types.set(row.date,row.status);
 const dayList=[...types.entries()].map(([date,status])=>({
  date,status,check_in:days.get(date)?.check_in||null,check_out:days.get(date)?.check_out||null,
  work_hours:Number(days.get(date)?.work_hours||0),overtime_hours:Number(days.get(date)?.overtime_hours||0),
  break_minutes:Number(days.get(date)?.break_minutes||0)
 })).sort((a,b)=>b.date.localeCompare(a.date));
 return json({success:true,month,timezone,current_day:today,staff_id:staffId,staff_name:person.name,can_view_documents:isAdmin||hasPermission(s,"hrm.staff.documents.self.view"),
  summary:{
   recorded_days:(attendance.results||[]).length,
   present_days:(attendance.results||[]).filter(d=>["present","late","half_day"].includes(String(d.status).toLowerCase())||Boolean(d.check_in)).length,
   absent_days:calendar?.absentDates.length||0,needs_roster_days:calendar?.unconfiguredDates.length||0,
   weekly_off_days:canViewWeeklyOff?offDates.length:null,leave_days:calendar?.leaveDates.length||0,
   work_hours:Number((attendance.results||[]).reduce((v,d)=>v+Number(d.work_hours||0),0).toFixed(2)),
   break_minutes:(attendance.results||[]).reduce((v,d)=>v+Number(d.break_minutes||0),0),
   scheduled_working_days:canViewWeeklyOff?monthlyWorkingDays(month,history):null
  },
  can_view_weekly_off:canViewWeeklyOff,
  scheduled_weekly_off_dates:canViewWeeklyOff?offDates:[],days:dayList,
  can_view_salary:isAdmin||hasPermission(s,"hrm.payroll.payslip.self"),
  salary:salary?{id:salary.id,month:salary.month,net_salary:salary.net_salary,status:salary.status,paid_date:salary.paid_date}:null,
  note:"Self-service: strictly the signed-in staff member's own date, attendance, weekly off and published salary. No other employees or unpublished payroll drafts are accessible."});
}

export async function loader(args:LoaderFunctionArgs){
 try{return await readOverview(args);}catch{return json({success:false,error:"My monthly attendance is temporarily unavailable. Retry shortly.",retryable:true},503);}
}
export async function action(){
 return Response.json({success:false,error:"Method not allowed"},{status:405,headers:{Allow:"GET, HEAD","Cache-Control":"private, no-store"}});
}
