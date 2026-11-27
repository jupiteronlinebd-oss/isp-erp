import {calculateAbsenceCalendar,type CalendarAttendance,type ApprovedLeave,type CompanyHoliday,type EmploymentPeriod,type AttendanceDayReview} from "./hrm-absence-calendar";
import type {WeeklyRoster} from "./hrm-weekly-off";
/**
 * Batch-load inputs only for caller-authorized staff IDs.
 * No synthetic attendance rows are written, so device/source evidence and past payroll stay intact.
 */
export async function loadAbsenceCalendars(db:D1Database,month:string,today:string,staff:ReadonlyArray<{id:number;hire_date?:string|null}>,defaultWeeklyOffs?:readonly number[]){
 const result=new Map<number,ReturnType<typeof calculateAbsenceCalendar>>();
 if(!staff.length)return result;
 const ids=staff.map(s=>s.id),q=ids.map(()=>"?").join(",");
 const end=month+"-31",start=month+"-01";
 const [rosters,attendance,leaves,holidays,assignments,periods,reviews]=await Promise.all([
  db.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id IN ("+q+") AND effective_from<=? ORDER BY staff_id,effective_from DESC").bind(...ids,end).all<WeeklyRoster>(),
  db.prepare("SELECT staff_id,date,status,check_in,check_out FROM employee_attendance WHERE staff_id IN ("+q+") AND date>=? AND date<=?").bind(...ids,start,end).all<CalendarAttendance&{staff_id:number}>(),
  db.prepare("SELECT l.staff_id,l.start_date,l.end_date,l.leave_type,COALESCE(p.is_paid,CASE WHEN l.leave_type='unpaid' THEN 0 ELSE 1 END) AS is_paid FROM leave_requests l LEFT JOIN hrm_leave_policies p ON p.leave_type=l.leave_type WHERE l.staff_id IN ("+q+") AND l.status='approved' AND l.end_date>=? AND l.start_date<=?").bind(...ids,start,end).all<ApprovedLeave&{staff_id:number}>(),
  db.prepare("SELECT branch_id,start_date,end_date FROM hrm_calendar_events WHERE event_type='holiday' AND is_active=1 AND end_date>=? AND start_date<=?").bind(start,end).all<CompanyHoliday&{branch_id:number|null}>(),
  db.prepare("SELECT staff_id,branch_id FROM staff_branch_scopes WHERE staff_id IN ("+q+")").bind(...ids).all<{staff_id:number;branch_id:number}>(),
  db.prepare("SELECT staff_id,start_date,end_date FROM hrm_employment_periods WHERE staff_id IN ("+q+")").bind(...ids).all<EmploymentPeriod&{staff_id:number}>(),
  db.prepare("SELECT r.staff_id,r.work_date AS date,r.decision,r.reason,r.reviewed_by,COALESCE(s.name,'HR') AS reviewed_by_name,r.reviewed_at FROM hrm_attendance_day_reviews r LEFT JOIN staff s ON s.id=r.reviewed_by WHERE r.staff_id IN ("+q+") AND r.work_date>=? AND r.work_date<=?").bind(...ids,start,end).all<AttendanceDayReview&{staff_id:number}>()
 ]);
 for(const s of staff){
  const branches=new Set((assignments.results||[]).filter(r=>r.staff_id===s.id).map(r=>r.branch_id));
  const history=(rosters.results||[]).filter(r=>r.staff_id===s.id);
  result.set(s.id,calculateAbsenceCalendar({
   month,today,hireDate:s.hire_date,
   roster:history,defaultWeeklyOffs,
   attendance:(attendance.results||[]).filter(r=>r.staff_id===s.id),
   approvedLeaves:(leaves.results||[]).filter(r=>r.staff_id===s.id),
   reviews:(reviews.results||[]).filter(r=>r.staff_id===s.id),
   holidays:(holidays.results||[]).filter(r=>r.branch_id===null||branches.has(Number(r.branch_id))),
   employmentPeriods:(periods.results||[]).filter(r=>r.staff_id===s.id)
  }));
 }
 return result;
}
