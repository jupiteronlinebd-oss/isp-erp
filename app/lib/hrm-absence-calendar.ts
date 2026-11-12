import {daysInMonth,isoDay,offOnDate,type WeeklyRoster} from "./hrm-weekly-off";

export type CalendarAttendance={date:string;status:string;check_in?:string|null;check_out?:string|null};
export type ApprovedLeave={start_date:string;end_date:string;leave_type?:string};
export type CompanyHoliday={start_date:string;end_date:string};
export type EmploymentPeriod={start_date:string;end_date:string|null};
export type AbsenceCalendarInput={
 month:string;today:string;hireDate?:string|null;roster:WeeklyRoster[];
 attendance:CalendarAttendance[];approvedLeaves?:ApprovedLeave[];
 holidays?:CompanyHoliday[];employmentPeriods?:EmploymentPeriod[];
};
/** Read-only daily classifications: do not write synthetic attendance rows, and never deduct days before the rota's effective date. */
export function calculateAbsenceCalendar(input:AbsenceCalendarInput){
 const {month,today,roster,attendance,hireDate}=input;
 const records=new Map(attendance.map(r=>[r.date,r]));
 const periods=input.employmentPeriods||[];
 const leave=input.approvedLeaves||[];
 const holidays=input.holidays||[];
 const absentDates:string[]=[],unconfiguredDates:string[]=[],leaveDates:string[]=[],holidayDates:string[]=[],scheduledOffDates:string[]=[],presentDates:string[]=[];
 for(let day=1,n=daysInMonth(month);day<=n;day++){
  const date=isoDay(month,day);
  if(date>=today)continue; // Today is not absent until tomorrow, including open check-ins.
  if(hireDate&&date<hireDate)continue;
  if(periods.length&&!periods.some(p=>date>=p.start_date&&(!p.end_date||date<=p.end_date)))continue;
  const row=records.get(date),status=String(row?.status||"").toLowerCase();
  // Verified attendance is present even if HR has not configured a weekly-off rota yet.
  // Do not inflate Needs Roster with dates that already have evidence of work.
  if(["present","late","half_day","work_from_home"].includes(status)||!!row?.check_in){presentDates.push(date);continue;}
  if(holidays.some(h=>date>=h.start_date&&date<=h.end_date)){holidayDates.push(date);continue;}
  if(leave.some(l=>date>=l.start_date&&date<=l.end_date)){leaveDates.push(date);continue;}
  if(["leave","on_leave","holiday"].includes(status)){leaveDates.push(date);continue;}
  // A missing rota prevents deciding whether an otherwise unrecorded date was a workday.
  if(!roster.some(r=>r.effective_from<=date)){unconfiguredDates.push(date);continue;}
  if(offOnDate(date,roster)||status==="weekly_off"){scheduledOffDates.push(date);continue;}
  // An explicitly recorded Absent and a missing completed working day both count,
  // only after employee hire, rota activation, and leave/holiday exclusion.
  absentDates.push(date);
 }
 return {absentDates,unconfiguredDates,leaveDates,holidayDates,scheduledOffDates,presentDates};
}
