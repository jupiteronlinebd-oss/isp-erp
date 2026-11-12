export type TrackingPunch={
 id:number;punch_type:string;occurred_at:string;source:string;processing_status:string;
 latitude:number|null;longitude:number|null;location_accuracy:number|null;location_name?:string|null;selfie_url?:string|null
};
export type TrackingDailyAttendance={check_in:string|null;check_out:string|null;work_hours:number|null;break_minutes:number|null;status:string|null};
export type EmployeeDutyState="no_punch"|"on_duty"|"on_lunch"|"checked_out"|"incomplete"|"review_pending";
export function deriveEmployeeDuty(events:TrackingPunch[],attendance:TrackingDailyAttendance|null|undefined,isToday:boolean){
 const processed=events.filter(e=>e.processing_status==="processed").slice().sort((a,b)=>a.occurred_at.localeCompare(b.occurred_at)||a.id-b.id);
 const pending=events.some(e=>e.processing_status==="pending");
 const last=processed.length?processed[processed.length-1]:null;
 const started=Boolean(attendance?.check_in)||processed.some(e=>e.punch_type==="check_in");
 const finished=Boolean(attendance?.check_out)||processed.some(e=>e.punch_type==="check_out");
 let lunch=false;
 for(const e of processed){if(e.punch_type==="break_start")lunch=true;else if(e.punch_type==="break_end")lunch=false;}
 const latestGps=processed.slice().reverse().find(e=>e.latitude!==null&&e.longitude!==null)??null;
 const status:EmployeeDutyState=finished?"checked_out":pending?"review_pending":!started?"no_punch":!isToday?"incomplete":lunch?"on_lunch":"on_duty";
 return {status,last_verified_at:last?.occurred_at??null,last_source:last?.source??null,
  last_gps:latestGps?{latitude:latestGps.latitude!,longitude:latestGps.longitude!,accuracy_m:latestGps.location_accuracy,at:latestGps.occurred_at,location_name:latestGps.location_name??null}:null,
  verified_events:processed.length,review_events:events.filter(e=>e.processing_status==="pending").length,
  check_in:attendance?.check_in??processed.find(e=>e.punch_type==="check_in")?.occurred_at??null,
  check_out:attendance?.check_out??processed.findLast(e=>e.punch_type==="check_out")?.occurred_at??null,
  break_minutes:Number(attendance?.break_minutes||0),work_hours:Number(attendance?.work_hours||0)
 };
}
