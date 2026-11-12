export type HrmDayAttendance={check_in:string|null;check_out:string|null};
export type HrmPunchEvent={punch_type:string;processing_status:string};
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
