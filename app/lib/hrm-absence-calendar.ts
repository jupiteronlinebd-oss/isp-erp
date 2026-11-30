import {daysInMonth,isoDay,offOnDate,weekdayOf,type WeeklyRoster} from "./hrm-weekly-off";

export type CalendarAttendance={date:string;status:string;check_in?:string|null;check_out?:string|null};
export type ApprovedLeave={start_date:string;end_date:string;leave_type?:string;is_paid?:number};
export type AttendanceDayReview={date:string;decision:"present"|"absent";reason:string;reviewed_by:number;reviewed_by_name?:string;reviewed_at:string};
export type CompanyHoliday={start_date:string;end_date:string};
export type EmploymentPeriod={start_date:string;end_date:string|null};
export type AbsenceCalendarInput={
 month:string;today:string;hireDate?:string|null;roster:WeeklyRoster[];
 attendance:CalendarAttendance[];approvedLeaves?:ApprovedLeave[];reviews?:AttendanceDayReview[];
 holidays?:CompanyHoliday[];employmentPeriods?:EmploymentPeriod[];defaultWeeklyOffs?:readonly number[];
};
/** Read-only daily classifications: do not write synthetic attendance rows, and never deduct days before the rota's effective date. */
export function calculateAbsenceCalendar(input:AbsenceCalendarInput){
 const {month,today,roster,attendance,hireDate}=input;
 const records=new Map(attendance.map(r=>[r.date,r]));
 const periods=input.employmentPeriods||[];
 const leave=input.approvedLeaves||[];
 const reviews=input.reviews||[];
 const holidays=input.holidays||[];
 const absentDates:string[]=[],unconfiguredDates:string[]=[],unverifiedDates:string[]=[],leaveDates:string[]=[],paidLeaveDates:string[]=[],unpaidLeaveDates:string[]=[],holidayDates:string[]=[],scheduledOffDates:string[]=[],presentDates:string[]=[],reviewedPresentDates:string[]=[],reviewedAbsentDates:string[]=[],holidayDutyDates:string[]=[];
 for(let day=1,n=daysInMonth(month);day<=n;day++){
  const date=isoDay(month,day);
  if(date>=today)continue; // Today is not absent until tomorrow, including open check-ins.
  if(hireDate&&date<hireDate)continue;
  if(periods.length&&!periods.some(p=>date>=p.start_date&&(!p.end_date||date<=p.end_date)))continue;
  const row=records.get(date),status=String(row?.status||"").toLowerCase(),review=reviews.find(r=>r.date===date);
  const hasRota=roster.some(r=>r.effective_from<=date);
  const isHoliday=holidays.some(h=>date>=h.start_date&&date<=h.end_date);
  const isOff=hasRota?offOnDate(date,roster):!!input.defaultWeeklyOffs?.includes(weekdayOf(date));
  // Verified attendance is present even if HR has not configured a weekly-off rota yet.
  // Do not inflate Needs Roster with dates that already have evidence of work.
  if(["present","late","half_day","work_from_home"].includes(status)||!!row?.check_in){presentDates.push(date);if(isHoliday||isOff)holidayDutyDates.push(date);continue;}
  if(isHoliday){holidayDates.push(date);continue;}
  if(input.defaultWeeklyOffs && (isOff||status==="weekly_off")){scheduledOffDates.push(date);continue;}
  const approvedLeave=leave.find(l=>date>=l.start_date&&date<=l.end_date);
  if(approvedLeave){leaveDates.push(date);if(Number(approvedLeave.is_paid)===0||approvedLeave.leave_type==="unpaid")unpaidLeaveDates.push(date);else paidLeaveDates.push(date);continue;}
  // A missing rota prevents deciding whether an otherwise unrecorded date was a workday.
  if(!hasRota&&!input.defaultWeeklyOffs){unconfiguredDates.push(date);continue;}
  if(isOff||status==="weekly_off"){scheduledOffDates.push(date);continue;}
  if(review?.decision==="present"){presentDates.push(date);reviewedPresentDates.push(date);continue;}
  if(review?.decision==="absent"){absentDates.push(date);reviewedAbsentDates.push(date);continue;}
  if(["leave","on_leave","holiday"].includes(status)){unverifiedDates.push(date);continue;}
  // An explicitly recorded Absent and a missing completed working day both count,
  // only after employee hire, rota activation, and leave/holiday exclusion.
  absentDates.push(date);if(review?.decision==="absent")reviewedAbsentDates.push(date);
 }
 return {holidayDutyDates,absentDates,unconfiguredDates,unverifiedDates,leaveDates,paidLeaveDates,unpaidLeaveDates,holidayDates,scheduledOffDates,presentDates,reviewedPresentDates,reviewedAbsentDates,reviewDecisions:reviews.filter(r=>r.date.slice(0,7)===month)};
}
