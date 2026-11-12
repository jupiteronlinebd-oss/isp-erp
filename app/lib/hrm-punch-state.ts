export type HrmDayAttendance={check_in:string|null;check_out:string|null};
export type HrmPunchEvent={punch_type:string;processing_status:string;occurred_at?:string|null};
export type HrmPunchName="check_in"|"check_out"|"break_start"|"break_end";
/** Four controls are always rendered. The backend is authoritative; this determines disabled state only. */
export function allowedPunches(day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[]){
 const valid=events.filter(e=>e.processing_status==="processed"||e.processing_status==="pending");
 const happened=(p:HrmPunchName)=>valid.some(e=>e.punch_type===p);
 const doneIn=Boolean(day?.check_in)||happened("check_in");
 const doneOut=Boolean(day?.check_out)||happened("check_out");
 const startedLunch=happened("break_start");
 const finishedLunch=happened("break_end");
 const underReview=valid.some(e=>e.processing_status==="pending");
 const canContinue=Boolean(day?.check_in)&&!underReview&&!doneOut;
 return {
  check_in:!doneIn&&!doneOut&&!underReview,
  break_start:canContinue&&!startedLunch,
  break_end:canContinue&&startedLunch&&!finishedLunch,
  check_out:canContinue&&(!startedLunch||finishedLunch)
 } as const;
}

/** Short verified statuses displayed inside all four visible attendance buttons. */
export function punchButtonStatus(punch:HrmPunchName,day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[]){
 const completed=events.filter(e=>e.processing_status==="processed");
 const done=(p:HrmPunchName)=>completed.some(e=>e.punch_type===p);
 const labels:Record<HrmPunchName,string>={check_in:"Check In",check_out:"Check Out",break_start:"Lunch Out",break_end:"Lunch In"};
 const title=labels[punch];
 const confirmed=punch==="check_in"?Boolean(day?.check_in)||done(punch)
  :punch==="check_out"?Boolean(day?.check_out)||done(punch):done(punch);
 if(confirmed)return {label:"Today "+title+" Done",kind:"done"} as const;
 if(events.some(e=>e.punch_type===punch&&e.processing_status==="pending"))return {label:"Pending Review",kind:"pending"} as const;
 const available=allowedPunches(day,events);
 if(available[punch])return {label:"Ready",kind:"ready"} as const;
 if(Boolean(day?.check_out)||done("check_out"))return {label:punch==="break_start"||punch==="break_end"?"Not Taken":"Shift Closed",kind:"locked"} as const;
 if(events.some(e=>e.processing_status==="pending"))return {label:"Awaiting Review",kind:"locked"} as const;
 if(punch==="check_out"&&done("break_start")&&!done("break_end"))return {label:"Lunch In First",kind:"locked"} as const;
 return {label:"Not Yet",kind:"locked"} as const;
}

/** Time-of-day in Bangladesh, derived from a verified event or reconciled daily record only. */
export function verifiedPunchTime(punch:HrmPunchName,day:HrmDayAttendance|null|undefined,events:HrmPunchEvent[]):string|null{
 const matching=events.filter(e=>e.punch_type===punch&&e.processing_status==="processed"&&e.occurred_at)
  .map(e=>e.occurred_at as string).sort();
 let stamp=matching.length?(punch==="check_out"||punch==="break_end"?matching[matching.length-1]:matching[0]):null;
 if(!stamp&&punch==="check_in")stamp=day?.check_in||null;
 if(!stamp&&punch==="check_out")stamp=day?.check_out||null;
 if(!stamp)return null;
 const parsed=Date.parse(stamp);
 if(!Number.isFinite(parsed))return null;
 return new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Dhaka",hour:"2-digit",minute:"2-digit",hour12:true}).format(new Date(parsed));
}

/** Bangladesh business day boundary, independent of the browser device timezone. */
export function bdWorkDate(instantMs:number):string{return new Date(instantMs+6*3600000).toISOString().slice(0,10);}
