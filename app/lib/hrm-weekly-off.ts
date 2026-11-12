/** ISP weekly off: roster records are effective-date history, not retroactive edits. */
export type WeeklyRoster = {staff_id:number; weekday:number; effective_from:string};
export const isoDay=(month:string,day:number)=>month+"-"+String(day).padStart(2,"0");
export const daysInMonth=(month:string)=>{const [y,m]=month.split("-").map(Number);return new Date(Date.UTC(y,m,0)).getUTCDate();};
export const weekdayOf=(date:string)=>new Date(date+"T00:00:00Z").getUTCDay();
export function offOnDate(date:string,history:WeeklyRoster[]):boolean {
 const record=history.filter(r=>r.effective_from<=date).sort((a,b)=>b.effective_from.localeCompare(a.effective_from))[0];
 return !!record&&Number(record.weekday)===weekdayOf(date);
}
export function rosterCoversMonth(month:string,history:WeeklyRoster[]):boolean {
 return history.some(r=>r.effective_from<=month+"-01");
}
export function scheduledOffDates(month:string,history:WeeklyRoster[]):string[] {
 const result:string[]=[];
 for(let day=1,n=daysInMonth(month);day<=n;day++){const date=isoDay(month,day);if(offOnDate(date,history))result.push(date);}
 return result;
}
/** Never invent a weekday for an unconfigured employee. Preserve the owner's four-off fallback. */
export function monthlyWorkingDays(month:string,history:WeeklyRoster[],fallbackWeeklyOffs=4):number {
 const days=daysInMonth(month);
 return Math.max(1,days-(rosterCoversMonth(month,history)?scheduledOffDates(month,history).length:fallbackWeeklyOffs));
}
