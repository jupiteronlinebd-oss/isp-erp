import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {daysInMonth,isoDay,offOnDate,scheduledOffDates,rosterCoversMonth,type WeeklyRoster} from "../lib/hrm-weekly-off";
import {loadAbsenceCalendars} from "../lib/hrm-absence-calendar.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const permit=(s:StaffSession,p:string)=>admin(s)||hasPermission(s,p);
const validMonth=(m:unknown):m is string=>typeof m==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(m);
const validDate=(x:unknown):x is string=>typeof x==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(x)&&!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const todayDhaka=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,10);
const scopeSql="EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?)";
const log=(db:D1Database,actor:number,action:string,id:string,before:unknown,after:unknown)=>db.prepare(
"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,'hrm','weekly_off',?,?,?)"
).bind(actor,action,id,before===null?null:JSON.stringify(before),JSON.stringify(after));

export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!permit(s,"hrm.weekly_off.view")&&!permit(s,"hrm.attendance.report"))return json({success:false,error:"Weekly-off view permission required"},403);
 const month=new URL(request.url).searchParams.get("month")||todayDhaka().slice(0,7);
 if(!validMonth(month))return json({success:false,error:"Invalid month"},400);
 const [staff,rosters,attend,credits,used,evidence,rule]=await Promise.all([
  env.DB.prepare("SELECT s.id,s.name,s.role,s.hire_date FROM staff s WHERE s.is_active=1 AND (?=1 OR "+scopeSql+") ORDER BY s.name LIMIT 1000").bind(admin(s)?1:0,s.staffId).all<{id:number;name:string;role:string;hire_date:string|null}>(),
  env.DB.prepare("SELECT r.staff_id,r.weekday,r.effective_from FROM hrm_weekly_off_roster r JOIN staff s ON s.id=r.staff_id WHERE r.effective_from<=? AND s.is_active=1 AND (?=1 OR "+scopeSql+") ORDER BY r.staff_id,r.effective_from DESC").bind(month+"-"+String(daysInMonth(month)).padStart(2,"0"),admin(s)?1:0,s.staffId).all<WeeklyRoster>(),
  env.DB.prepare("SELECT a.staff_id,a.date,a.status,a.work_hours,a.check_in,a.check_out FROM employee_attendance a JOIN staff s ON s.id=a.staff_id WHERE substr(a.date,1,7)=? AND s.is_active=1 AND (?=1 OR "+scopeSql+")").bind(month,admin(s)?1:0,s.staffId).all<{staff_id:number;date:string;status:string;work_hours:number;check_in:string|null;check_out:string|null}>(),
  env.DB.prepare("SELECT c.staff_id,c.work_date,c.status FROM hrm_comp_off_credits c JOIN staff s ON s.id=c.staff_id WHERE s.is_active=1 AND (?=1 OR "+scopeSql+")").bind(admin(s)?1:0,s.staffId).all<{staff_id:number;work_date:string;status:string}>(),
  env.DB.prepare("SELECT l.staff_id,COALESCE(SUM(l.days),0) AS used FROM leave_requests l JOIN staff s ON s.id=l.staff_id WHERE l.leave_type='comp_off' AND l.status='approved' AND s.is_active=1 AND (?=1 OR "+scopeSql+") GROUP BY l.staff_id").bind(admin(s)?1:0,s.staffId).all<{staff_id:number;used:number}>(),
  env.DB.prepare("SELECT e.staff_id,substr(e.occurred_at,1,10) AS day,COUNT(DISTINCT e.punch_type) AS punches FROM hrm_attendance_events e JOIN staff s ON s.id=e.staff_id WHERE substr(e.occurred_at,1,7)=? AND e.processing_status='processed' AND e.punch_type IN ('check_in','check_out') AND s.is_active=1 AND (?=1 OR "+scopeSql+") GROUP BY e.staff_id,substr(e.occurred_at,1,10)").bind(month,admin(s)?1:0,s.staffId).all<{staff_id:number;day:string;punches:number}>(),
  env.DB.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>()
 ]);
 const standard=Math.max(1,Number(rule?.standard_work_hours||8));
 const calendars=await loadAbsenceCalendars(env.DB,month,todayDhaka(),(staff.results||[]).map(s=>({id:s.id,hire_date:s.hire_date})));
 const staffIds=(staff.results||[]).map(s=>s.id);
 const ownPunchPermissions=staffIds.length?
  await env.DB.prepare("SELECT DISTINCT sr.staff_id FROM staff_role_assignments sr JOIN role_permissions rp ON rp.role_id=sr.role_id AND rp.allowed=1 JOIN permissions p ON p.id=rp.permission_id WHERE p.permission_key='hrm.attendance.self' AND sr.staff_id IN ("+staffIds.map(()=>"?").join(",")+")").bind(...staffIds).all<{staff_id:number}>()
 :{results:[] as {staff_id:number}[]};
 const canPunchIds=new Set((ownPunchPermissions.results||[]).map(p=>p.staff_id));
 const rows=(staff.results||[]).map(st=>{
  const history=(rosters.results||[]).filter(r=>r.staff_id===st.id);
  const days=scheduledOffDates(month,history);
  const classified=calendars.get(st.id);
  const shifts=(attend.results||[]).filter(a=>a.staff_id===st.id&&days.includes(a.date)&&["present","late"].includes(String(a.status).toLowerCase())&&!!a.check_in&&!!a.check_out);
  const worked=shifts.filter(a=>Number(a.work_hours)>=standard&&(evidence.results||[]).some(v=>v.staff_id===st.id&&v.day===a.date&&Number(v.punches)===2)).map(a=>a.date);
  const partial=shifts.filter(a=>Number(a.work_hours)<standard).map(a=>a.date);
  const total=(credits.results||[]).filter(c=>c.staff_id===st.id&&c.status==="approved").length;
  const consumed=Number((used.results||[]).find(v=>v.staff_id===st.id)?.used||0);
  const approvedDates=(credits.results||[]).filter(c=>c.staff_id===st.id&&c.status==="approved").map(c=>c.work_date);
  return {staff_id:st.id,staff_name:st.name,weekday:history[0]?.weekday??null,effective_from:history[0]?.effective_from??null,
   off_dates:days,worked_dates:worked,partial_dates:partial,
   pending_dates:worked.filter(d=>!approvedDates.includes(d)),approved_dates:approvedDates.filter(d=>d.slice(0,7)===month),
   earned:total,used:consumed,balance:Math.max(0,total-consumed),
   absent_days:classified?.absentDates.length||0,
   needs_roster_days:classified?.unconfiguredDates.length||0,
   present_dates:classified?.presentDates.length||0,
   can_self_punch:st.role==="admin"||st.role==="super_admin"||canPunchIds.has(st.id),
   full_month_roster:rosterCoversMonth(month,history)};
 });
 const needsReview=rows.reduce((sum,r)=>sum+r.needs_roster_days,0);
 return json({success:true,month,standardHours:standard,canManage:permit(s,"hrm.weekly_off.manage"),rows,needsReview,
 note:"Needs Roster means attendance days needing an authorized rota, not confirmed absence. Only verified full-day weekly-off shifts are eligible for independent Comp Off approval; no automatic cash payout."});
}

export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!permit(s,"hrm.weekly_off.manage"))return json({success:false,error:"HR weekly-off management permission required"},403);
 let b:any;try{b=await request.json();if(!b||typeof b!=="object"||Array.isArray(b))throw Error();}catch{return json({success:false,error:"JSON object required"},400);}
 const staffId=Number(b.staff_id);
 if(!Number.isSafeInteger(staffId)||staffId<1)return json({success:false,error:"Valid staff required"},400);
 const target=await env.DB.prepare("SELECT s.id,s.name FROM staff s WHERE s.id=? AND s.is_active=1 AND (?=1 OR "+scopeSql+")").bind(staffId,admin(s)?1:0,s.staffId).first<{id:number;name:string}>();
 if(!target)return json({success:false,error:"Staff not found in authorized scope"},404);
 if(b.operation==="set_roster"){
  const weekday=Number(b.weekday),effective=b.effective_from;
  if(!Number.isInteger(weekday)||weekday<0||weekday>6||!validDate(effective)||effective<todayDhaka().slice(0,7)+"-01")return json({success:false,error:"Choose a valid weekday; backdating is restricted to the current calendar month"},400);
  if(effective<todayDhaka()){
   const locked=await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status IN ('pending','approved','paid') LIMIT 1").bind(staffId,effective.slice(0,7)).first();
   if(locked)return json({success:false,error:"Cannot backdate roster after payroll was generated for this month; resolve under separate authorized correction"},409);
  }
  const prior=await env.DB.prepare("SELECT weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id=? AND effective_from=?").bind(staffId,effective).first();
  await env.DB.prepare("INSERT INTO hrm_weekly_off_roster(staff_id,weekday,effective_from,created_by) VALUES(?,?,?,?) ON CONFLICT(staff_id,effective_from) DO UPDATE SET weekday=excluded.weekday,created_by=excluded.created_by,created_at=datetime('now')").bind(staffId,weekday,effective,s.staffId).run();
  await log(env.DB,s.staffId,"hrm.weekly_off.roster",String(staffId),prior,{weekday,effective_from:effective}).run();
  return json({success:true,message:"Weekly-off roster saved with effective date and audit history"});
 }
 if(b.operation==="approve_comp_off"){
  const date=b.work_date;
  if(!validDate(date)||date>todayDhaka())return json({success:false,error:"Valid past/today work date required"},400);
  if(staffId===s.staffId)return json({success:false,error:"Cannot approve your own compensatory leave"},403);
  const history=await env.DB.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id=? AND effective_from<=? ORDER BY effective_from DESC").bind(staffId,date).all<WeeklyRoster>();
  if(!offOnDate(date,history.results||[]))return json({success:false,error:"Not a scheduled weekly off for that staff member"},409);
  const rule=await env.DB.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>();
  const minimum=Math.max(1,Number(rule?.standard_work_hours||8));
  const verified=await env.DB.prepare("SELECT COUNT(DISTINCT punch_type) AS punches FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,10)=? AND processing_status='processed' AND punch_type IN ('check_in','check_out')").bind(staffId,date).first<{punches:number}>();
  if(Number(verified?.punches||0)!==2)return json({success:false,error:"Verified Check-in and Check-out event evidence is required for compensatory leave credit"},409);
  const day=await env.DB.prepare("SELECT status,work_hours,check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=?").bind(staffId,date).first<{status:string;work_hours:number;check_in:string|null;check_out:string|null}>();
  if(!day||!["present","late"].includes(String(day.status).toLowerCase())||!day.check_in||!day.check_out||Number(day.work_hours)<minimum)return json({success:false,error:"A complete verified full-day attendance record is required"},409);
  const inserted=await env.DB.prepare("INSERT OR IGNORE INTO hrm_comp_off_credits(staff_id,work_date,approved_by) VALUES(?,?,?)").bind(staffId,date,s.staffId).run();
  if(!Number(inserted.meta?.changes))return json({success:false,error:"Compensatory-off decision already exists for this date"},409);
  await log(env.DB,s.staffId,"hrm.weekly_off.credit",String(staffId)+":"+date,null,{status:"approved",standard_hours:minimum,work_hours:day.work_hours}).run();
  return json({success:true,message:"One compensatory day credited. No cash or payroll record changed"});
 }
 return json({success:false,error:"Unknown operation"},400);
}
