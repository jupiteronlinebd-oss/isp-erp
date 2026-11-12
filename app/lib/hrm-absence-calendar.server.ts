import {calculateAbsenceCalendar,type CalendarAttendance,type ApprovedLeave,type CompanyHoliday,type EmploymentPeriod} from "./hrm-absence-calendar";
import type {WeeklyRoster} from "./hrm-weekly-off";
/**
 * Batch-load inputs only for caller-authorized staff IDs.
 * No synthetic attendance rows are written, so device/source evidence and past payroll stay intact.
 */
export async function loadAbsenceCalendars(db:D1Database,month:string,today:string,staff:ReadonlyArray<{id:number;hire_date?:string|null}>){
 const result=new Map<number,ReturnType<typeof calculateAbsenceCalendar>>();
 if(!staff.length)return result;
 const ids=staff.map(s=>s.id),q=ids.map(()=>"?").join(",");
 const end=month+"-31",start=month+"-01";
 const [rosters,attendance,leaves,holidays,assignments,periods]=await Promise.all([
  db.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id IN ("+q+") AND effective_from<=? ORDER BY staff_id,effective_from DESC").bind(...ids,end).all<WeeklyRoster>(),
  db.prepare("SELECT staff_id,date,status,check_in,check_out FROM employee_attendance WHERE staff_id IN ("+q+") AND date>=? AND date<=?").bind(...ids,start,end).all<CalendarAttendance&{staff_id:number}>(),
  db.prepare("SELECT staff_id,start_date,end_date,leave_type FROM leave_requests WHERE staff_id IN ("+q+") AND status='approved' AND end_date>=? AND start_date<=?").bind(...ids,start,end).all<ApprovedLeave&{staff_id:number}>(),
  db.prepare("SELECT branch_id,start_date,end_date FROM hrm_calendar_events WHERE event_type='holiday' AND is_active=1 AND end_date>=? AND start_date<=?").bind(start,end).all<CompanyHoliday&{branch_id:number|null}>(),
  db.prepare("SELECT staff_id,branch_id FROM staff_branch_scopes WHERE staff_id IN ("+q+")").bind(...ids).all<{staff_id:number;branch_id:number}>(),
  db.prepare("SELECT staff_id,start_date,end_date FROM hrm_employment_periods WHERE staff_id IN ("+q+") AND start_date<=? AND (end_date IS NULL OR end_date>=?)").bind(...ids,end,start).all<EmploymentPeriod&{staff_id:number}>()
 ]);
 for(const s of staff){
  const branches=new Set((assignments.results||[]).filter(r=>r.staff_id===s.id).map(r=>r.branch_id));
  const history=(rosters.results||[]).filter(r=>r.staff_id===s.id);
  result.set(s.id,calculateAbsenceCalendar({
   month,today,hireDate:s.hire_date,
   roster:history,
   attendance:(attendance.results||[]).filter(r=>r.staff_id===s.id),
   approvedLeaves:(leaves.results||[]).filter(r=>r.staff_id===s.id),
   holidays:(holidays.results||[]).filter(r=>r.branch_id===null||branches.has(Number(r.branch_id))),
   employmentPeriods:(periods.results||[]).filter(r=>r.staff_id===s.id)
  }));
 }
 return result;
}
