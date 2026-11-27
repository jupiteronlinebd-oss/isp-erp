import {hrmLocalStamp,hrmWorkDate,LEGACY_HRM_TIME_ZONE,precedingHrmDate,validHrmTimeZone,HRM_MAX_SHIFT_MILLISECONDS} from "./hrm-punch-state";

export async function readHrmTimeZone(db:D1Database):Promise<string>{
 // Settings are selected from the ERP/D1 binding already assigned to this installation, never from client input.
 const {results}=await db.prepare("SELECT value FROM settings WHERE key IN ('timezone','tenant_timezone') ORDER BY CASE key WHEN 'timezone' THEN 0 ELSE 1 END").all<{value:string}>();
 return (results||[]).map(row=>row.value?.trim()).find(validHrmTimeZone)||LEGACY_HRM_TIME_ZONE;
}
/** Old evidence already carries its original local civil timestamp. Never recategorize history when a policy changes. */
export function attendanceWorkDateSql(alias=""){
 const raw=alias+"raw_payload_json",stamp=alias+"occurred_at";
 return "COALESCE(CASE WHEN json_valid("+raw+") THEN json_extract("+raw+",'$.attendance_work_date') END,substr("+stamp+",1,10))";
}
export function attendanceEventWorkDate(event:{occurred_at:string;raw_payload_json?:string|null}){
 let tagged:unknown;try{tagged=JSON.parse(event.raw_payload_json||"{}")?.attendance_work_date;}catch{/* legacy metadata */}
 return typeof tagged==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(tagged)?tagged:event.occurred_at.slice(0,10);
}
type ShiftDay={date:string;check_in:string|null;check_out:string|null;status:string};
export async function attendancePunchDay(db:D1Database,staffId:number,punch:string,instantMs:number,timeZone:string){
 const today=hrmWorkDate(instantMs,timeZone),previous=precedingHrmDate(today);
 if(punch==="check_in")return today;
 const rows=await db.prepare("SELECT date,check_in,check_out,status FROM employee_attendance WHERE staff_id=? AND date IN (?,?)").bind(staffId,today,previous).all<ShiftDay>();
 if((rows.results||[]).some(row=>row.date===today&&Boolean(row.check_in)))return today;
 const open=(rows.results||[]).find(row=>row.date===previous&&row.check_in&&!row.check_out&&!["absent","leave","on_leave"].includes(String(row.status).toLowerCase()));
 const start=open?.check_in?Date.parse(open.check_in):NaN;
 return Number.isFinite(start)&&instantMs>=start&&instantMs-start<=HRM_MAX_SHIFT_MILLISECONDS?previous:today;
}

type Punch={occurred_at:string;punch_type:string;source:string};
const isoTime=(s:string|null|undefined)=>{const v=s?Date.parse(s):NaN;return Number.isFinite(v)?v:null;};
export function bdDateFromInstant(value:string,timeZone=LEGACY_HRM_TIME_ZONE):string|null{
 const timestamp=Date.parse(value);
 return Number.isFinite(timestamp)?hrmWorkDate(timestamp,timeZone):null;
}

type BreakWindow={start:number;end:number};
/**
 * One staff/date = one payroll attendance day, regardless of Mobile GPS or device source.
 * Keep every verified punch for provenance; only reconcile the canonical daily row.
 * An unclosed/invalid lunch interval is marked for HR review rather than guessing paid hours.
 * Locked approved/paid payroll months remain untouched.
 */
export async function reconcileAttendanceDay(db:D1Database,staffId:number,day:string,timeZone?:string){
 const zone=timeZone??await readHrmTimeZone(db);
 const {results}=await db.prepare("SELECT occurred_at,punch_type,source FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND "+attendanceWorkDateSql()+"=? ORDER BY julianday(occurred_at),id").bind(staffId,day).all<Punch>();
 const valid=(results||[]).map(p=>({...p,time:isoTime(p.occurred_at)})).filter((p):p is Punch&{time:number}=>p.time!==null);
 const current=await db.prepare("SELECT id,check_in,check_out,status FROM employee_attendance WHERE staff_id=? AND date=?").bind(staffId,day).first<{id:number;check_in:string|null;check_out:string|null;status:string}>();
 const locked=await db.prepare("SELECT 1 AS locked FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(staffId,day.slice(0,7)).first();
 if(locked)return {reconciled:false,locked:true,eventCount:valid.length};
 const checkIns=valid.filter(p=>p.punch_type==="check_in").map(p=>p.time);
 const checkOuts=valid.filter(p=>p.punch_type==="check_out").map(p=>p.time);
 const oldStart=isoTime(current?.check_in),oldEnd=isoTime(current?.check_out);
 if(oldStart!==null)checkIns.push(oldStart);
 if(oldEnd!==null)checkOuts.push(oldEnd);
 if(!checkIns.length)return {reconciled:false,locked:false,eventCount:valid.length};
 const checkIn=Math.min(...checkIns);
 const validOuts=checkOuts.filter(t=>t>checkIn&&t-checkIn<=HRM_MAX_SHIFT_MILLISECONDS);
 const checkOut=validOuts.length?Math.max(...validOuts):null;
 // Explicit HR leave or absence records are not overwritten by device/mobile punches.
 if(current&&["absent","leave","on_leave"].includes(String(current.status||"").toLowerCase()))
  return {reconciled:false,locked:false,needsReview:true,reason:"An existing leave/absence entry requires HR review",eventCount:valid.length};

 const upper=checkOut??Number.POSITIVE_INFINITY;
 const breaks=valid.filter(p=>p.punch_type==="break_start"||p.punch_type==="break_end")
  .filter(p=>p.time>=checkIn&&p.time<=upper);
 let opened:number|null=null,invalid=false;
 const intervals:BreakWindow[]=[];
 for(const p of breaks){
  if(p.punch_type==="break_start"){
   // Repeated punches from two sources while a lunch is open do not start another paid break.
   if(opened===null)opened=p.time;
  }else if(opened!==null && p.time>opened){
   intervals.push({start:opened,end:p.time});
   opened=null;
  }else invalid=true;
 }
 // Never infer the end of an open lunch, even when check-out has been recorded.
 // It must be closed by Lunch In or reviewed by an authorized HR user.
 if(invalid||(opened!==null&&checkOut!==null)){
  return {reconciled:false,locked:false,needsReview:true,reason:"Unpaired or out-of-order lunch punch",eventCount:valid.length};
 }
 const grossHours=checkOut===null?0:Math.max(0,Math.min(24,(checkOut-checkIn)/3600000));
 const breakMinutes=intervals.reduce((sum,w)=>sum+(w.end-w.start)/60000,0);
 const workedHours=checkOut===null?0:Math.max(0,grossHours-breakMinutes/60);
 const rule=await db.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>();
 const overtime=Math.max(0,workedHours-Math.max(1,Number(rule?.standard_work_hours||8)));
 const stampedIn=hrmLocalStamp(checkIn,zone),stampedOut=checkOut===null?null:hrmLocalStamp(checkOut,zone);
 await db.prepare(`INSERT INTO employee_attendance(staff_id,date,check_in,check_out,status,gross_hours,break_minutes,work_hours,overtime_hours,notes)
 SELECT ?,?,?,?,'present',?,?,?,?,'Combined attendance: see per-source event history'
 WHERE NOT EXISTS(SELECT 1 FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid'))
 ON CONFLICT(staff_id,date) DO UPDATE SET check_in=excluded.check_in,check_out=excluded.check_out,
 status=CASE WHEN lower(employee_attendance.status) IN ('late','half_day') THEN employee_attendance.status ELSE 'present' END,
 gross_hours=excluded.gross_hours,break_minutes=excluded.break_minutes,
 work_hours=excluded.work_hours,overtime_hours=excluded.overtime_hours
 WHERE lower(employee_attendance.status) NOT IN ('absent','leave','on_leave')`)
 .bind(staffId,day,stampedIn,stampedOut,Number(grossHours.toFixed(2)),Number(breakMinutes.toFixed(2)),Number(workedHours.toFixed(2)),Number(overtime.toFixed(2)),staffId,day.slice(0,7)).run();
 return {reconciled:true,locked:false,eventCount:valid.length,grossHours:Number(grossHours.toFixed(2)),breakMinutes:Number(breakMinutes.toFixed(2)),
   workHours:Number(workedHours.toFixed(2)),checkIn:stampedIn,checkOut:stampedOut,breakOpen:opened!==null};
}
