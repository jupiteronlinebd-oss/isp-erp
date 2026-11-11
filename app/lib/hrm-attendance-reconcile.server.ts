type Punch={occurred_at:string;punch_type:string;source:string};
const isoTime=(s:string|null|undefined)=>{const v=s?Date.parse(s):NaN;return Number.isFinite(v)?v:null;};
const bdStamp=(ms:number)=>new Date(ms+6*3600000).toISOString().replace("Z","+06:00");
export function bdDateFromInstant(value:string):string|null{
 const timestamp=Date.parse(value);
 return Number.isFinite(timestamp)?new Date(timestamp+6*3600000).toISOString().slice(0,10):null;
}
/**
 * Reconciles trusted, processed mobile and physical-device events into one daily row.
 * All source events remain distinct; one staff/day contributes at most one attendance day.
 * Approved/paid payroll periods are not silently re-calculated.
 */
export async function reconcileAttendanceDay(db:D1Database,staffId:number,day:string){
 const events=await db.prepare("SELECT occurred_at,punch_type,source FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND substr(occurred_at,1,10)=? ORDER BY occurred_at,id").bind(staffId,day).all<Punch>();
 const valid=(events.results||[]).map(p=>({...p,time:isoTime(p.occurred_at)})).filter((p):p is Punch&{time:number}=>p.time!==null);
 const current=await db.prepare("SELECT id,check_in,check_out,status FROM employee_attendance WHERE staff_id=? AND date=?").bind(staffId,day).first<{id:number;check_in:string|null;check_out:string|null;status:string}>();
 const month=day.slice(0,7);
 const locked=await db.prepare("SELECT 1 AS locked FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(staffId,month).first();
 if(locked)return {reconciled:false,locked:true,eventCount:valid.length};
 const checkIns=valid.filter(p=>p.punch_type==="check_in").map(p=>p.time);
 const checkOuts=valid.filter(p=>p.punch_type==="check_out").map(p=>p.time);
 const oldStart=isoTime(current?.check_in),oldEnd=isoTime(current?.check_out);
 if(oldStart!==null)checkIns.push(oldStart);
 if(oldEnd!==null)checkOuts.push(oldEnd);
 if(!checkIns.length)return {reconciled:false,locked:false,eventCount:valid.length};
 const checkIn=Math.min(...checkIns),validCheckOuts=checkOuts.filter(t=>t>checkIn);
 const checkOut=validCheckOuts.length?Math.max(...validCheckOuts):null;
 const hours=checkOut===null?0:Math.max(0,Math.min(24,(checkOut-checkIn)/3600000));
 // Do not convert an explicitly recorded leave/absence status into salary-bearing presence silently.
 if(current&&["absent","leave","on_leave"].includes(String(current.status||"").toLowerCase()))
  return {reconciled:false,needsReview:true,locked:false,eventCount:valid.length};
 const standard=await db.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>();
 const overtime=Math.max(0,hours-Math.max(1,Number(standard?.standard_work_hours||8)));
 const stampedIn=bdStamp(checkIn),stampedOut=checkOut===null?null:bdStamp(checkOut);
 await db.prepare("INSERT INTO employee_attendance(staff_id,date,check_in,check_out,status,work_hours,overtime_hours,notes) VALUES(?,?,?,?,'present',?,?,'Combined attendance: see source events') ON CONFLICT(staff_id,date) DO UPDATE SET check_in=excluded.check_in,check_out=excluded.check_out,status='present',work_hours=excluded.work_hours,overtime_hours=excluded.overtime_hours").bind(staffId,day,stampedIn,stampedOut,Number(hours.toFixed(2)),Number(overtime.toFixed(2))).run();
 return {reconciled:true,locked:false,eventCount:valid.length,workHours:Number(hours.toFixed(2)),checkIn:stampedIn,checkOut:stampedOut};
}
