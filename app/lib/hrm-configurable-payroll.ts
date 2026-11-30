export type ConfiguredPayrollPolicy={
 shiftStart:string; shiftEnd:string; weeklyOffs:number[];
 lateMode:"none"|"deduction"|"half_day"; lateEvery:number; lateDeductionDays:number;
 holidayDutyBonus:number;
};
export type VerifiedShift={date:string;check_in:string|null;check_out:string|null;work_hours:number;break_minutes:number;status:string};
export type ShiftBreak={start:number;end:number};
const stamp=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isInteger(v)&&v>=min&&v<=max;
const bounded=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max;
export const payrollMoney=(value:number)=>Math.round((value+Number.EPSILON)*100)/100;
export function configuredPayrollPolicy(raw:unknown):ConfiguredPayrollPolicy|null {
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const p=raw as Record<string,unknown>;
 const {shiftStart,shiftEnd,weeklyOffs,lateMode,lateEvery,lateDeductionDays,holidayDutyBonus}=p;
 if(typeof shiftStart!=="string"||typeof shiftEnd!=="string"||!clock.test(shiftStart)||!clock.test(shiftEnd)||shiftStart===shiftEnd||
  !Array.isArray(weeklyOffs)||weeklyOffs.length>6||!weeklyOffs.every(v=>integer(v,0,6))||new Set(weeklyOffs).size!==weeklyOffs.length||
  (lateMode!=="none"&&lateMode!=="deduction"&&lateMode!=="half_day")||!integer(lateEvery,1,31)||!bounded(lateDeductionDays,0,31)||!bounded(holidayDutyBonus,0,1_000_000_000))return null;
 return {shiftStart,shiftEnd,weeklyOffs:[...weeklyOffs].sort(),lateMode,lateEvery,lateDeductionDays,holidayDutyBonus:payrollMoney(holidayDutyBonus)};
}
export function parseStoredPayrollPolicy(raw:unknown):ConfiguredPayrollPolicy|null {
 if(raw===null||raw===undefined)return null;
 const p=typeof raw==="string"?configuredPayrollPolicy(JSON.parse(raw)):null;
 if(!p)throw Error("The stored HR/payroll policy is invalid; review settings before generating salaries.");
 return p;
}
export function payrollInstant(raw:string|null|undefined):number|null {
 if(typeof raw!=="string"||!stamp.test(raw))return null;
 const n=Date.parse(raw);return Number.isFinite(n)?n:null;
}
const formatter=new Map<string,Intl.DateTimeFormat>();
function localWall(epoch:number,zone:string){
 let fmt=formatter.get(zone);
 if(!fmt){fmt=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});formatter.set(zone,fmt);}
 const v=Object.fromEntries(fmt.formatToParts(epoch).map(({type,value})=>[type,value]));
 return v.year+"-"+v.month+"-"+v.day+"T"+v.hour+":"+v.minute+":"+v.second;
}
/** Resolve a local shift marker to a real instant. If there is no unique such
 * instant (a DST gap/fold), require review rather than invent pay. */
export function payrollShiftInstant(date:string,time:string,zone:string):number|null{
 const wall=date+"T"+time+":00";
 const guess=Date.parse(wall+"Z");if(!Number.isFinite(guess))return null;
 const matches=new Set<number>();
 for(const sample of [guess-86400000,guess,guess+86400000]){
  const offset=Date.parse(localWall(sample,zone)+"Z")-sample;
  const candidate=guess-offset;
  if(localWall(candidate,zone)===wall)matches.add(candidate);
 }
 return matches.size===1?[...matches][0]:null;
}
/** Shift dates are tenant-local civil dates. Advance the date, not the
 * resolved instant, when the end clock denotes the following morning. */
export function payrollShiftWindow(date:string,policy:ConfiguredPayrollPolicy,zone:string){
 const start=payrollShiftInstant(date,policy.shiftStart,zone);
 const civilDate=new Date(date+"T00:00:00Z");
 if(start===null||!Number.isFinite(civilDate.getTime())||policy.shiftStart===policy.shiftEnd)return null;
 if(policy.shiftEnd<policy.shiftStart)civilDate.setUTCDate(civilDate.getUTCDate()+1);
 const end=payrollShiftInstant(civilDate.toISOString().slice(0,10),policy.shiftEnd,zone);
 return end!==null&&end>start?{start,end}:null;
}
export function calculateConfiguredPayroll(input:{
 basic:number; advances:number; workingDays:number; standardHours:number;
 overtimeMultiplier:number; graceMinutes:number; absentDeduction:boolean;
 policy:ConfiguredPayrollPolicy; timeZone:string; absentDays:number; unpaidLeaveDays:number;
 presentDays:number; dutyDates:ReadonlySet<string>; shifts:VerifiedShift[];
 breaksByDate:ReadonlyMap<string,readonly ShiftBreak[]>;
}){
 const p=input.policy,dayRate=input.basic/input.workingDays;
 let lateDays=0,markedHalfDays=0,holidayDuties=0,overtimeHours=0;
 for(const shift of input.shifts){
  const start=payrollInstant(shift.check_in),end=payrollInstant(shift.check_out);
  const worked=Number(shift.work_hours),breakMinutes=Number(shift.break_minutes);
  if(start===null||end===null||end<=start||!bounded(worked,0,24)||!bounded(breakMinutes,0,1440)||end-start>86400000)return {ok:false as const,reason:"Incomplete or invalid attendance shift"};
  const duty=input.dutyDates.has(shift.date);
  const window=payrollShiftWindow(shift.date,p,input.timeZone);
  if(!window)return {ok:false as const,reason:"Shift time has no unique instant in the configured timezone"};
  const {start:shiftStart,end:shiftEnd}=window;
  if(duty&&worked>0)holidayDuties++;
  if(!duty&&shift.status.toLowerCase()==="half_day")markedHalfDays++;
  else if(!duty&&start>shiftStart+input.graceMinutes*60000)lateDays++;
  const overtimeFrom=Math.max(start,shiftEnd);
  const after=Math.max(0,end-overtimeFrom);
  if(after){
   const intervals=input.breaksByDate.get(shift.date)||[];
   if(breakMinutes>0&&start<shiftEnd){
    const minutesRecorded=intervals.reduce((sum,b)=>sum+(b.end-b.start)/60000,0);
    if(Math.abs(minutesRecorded-breakMinutes)>0.02)return {ok:false as const,reason:"Lunch timing is required to calculate overtime"};
   }
   const afterBreak=intervals.reduce((sum,b)=>sum+Math.max(0,Math.min(end,b.end)-Math.max(overtimeFrom,b.start)),0);
   overtimeHours+=Math.min(worked,Math.max(0,after-afterBreak)/3600000);
  }
 }
 const lateGroups=Math.floor(lateDays/p.lateEvery);
 const lateDaysDeducted=p.lateMode==="deduction"?lateGroups*p.lateDeductionDays:p.lateMode==="half_day"?lateGroups*.5:0;
 const absentDeduction=payrollMoney(input.absentDeduction?dayRate*(input.absentDays+input.unpaidLeaveDays+markedHalfDays*.5):0);
 const lateDeduction=payrollMoney(dayRate*lateDaysDeducted);
 const overtimePay=payrollMoney(dayRate/input.standardHours*overtimeHours*input.overtimeMultiplier);
 const bonus=payrollMoney(holidayDuties*p.holidayDutyBonus);
 const deductions=payrollMoney(absentDeduction+lateDeduction);
 const beforeAdvance=payrollMoney(Math.max(0,input.basic+overtimePay+bonus-deductions));
 if(input.advances>beforeAdvance)return {ok:false as const,reason:"Advance recovery exceeds payable salary; review with payroll"};
 return {ok:true as const,basic:input.basic,overtimePay,bonus,absentDeduction,lateDeduction,deductions,advanceDeduction:input.advances,
  net:payrollMoney(beforeAdvance-input.advances),overtimeHours:Math.round(overtimeHours*10000)/10000,
  lateDays,lateGroups,lateDaysDeducted,markedHalfDays,holidayDuties,unpaidLeaveDays:input.unpaidLeaveDays,
  absentDays:input.absentDays,presentDays:input.presentDays,workingDays:input.workingDays};
}

/** Only schema lag gets a legacy read fallback. Operational data failures surface. */
export function missingPayrollSchema(error:unknown,name:"hrm_payroll_calculations"|"calculation_policy_json"){
 const message=error instanceof Error?error.message:String(error);
 return name==="hrm_payroll_calculations"?/no such table: (?:main\.)?hrm_payroll_calculations\b/i.test(message):/no such column: (?:\w+\.)?calculation_policy_json\b/i.test(message);
}
