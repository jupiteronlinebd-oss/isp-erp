import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {attendanceEventWorkDate,attendanceWorkDateSql,readHrmTimeZone,reconcileAttendanceDay} from "../lib/hrm-attendance-reconcile.server";
import {hrmWorkDate} from "../lib/hrm-punch-state";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const monthValid=(s:string)=>/^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
const csvCell=(v:unknown)=>{const s=String(v??"");return '"'+(/^[\s]*[=+@-]/.test(s)?"'"+s:s).replaceAll('"','""')+'"';};
type EventRow={id:number;staff_id:number;staff_name:string;occurred_at:string;punch_type:string;source:string;processing_status:string;latitude:number|null;longitude:number|null;location_accuracy:number|null;device_name:string|null;device_uid:string|null;branch_name:string|null;location_name:string|null;selfie_r2_key:string|null;raw_payload_json:string|null};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 const manage=admin(s)||hasPermission(s,"hrm.attendance.events.view")||hasPermission(s,"hrm.attendance.report");
 const self=manage||hasPermission(s,"hrm.attendance.self")||hasPermission(s,"hrm.view");
 if(!self)return json({success:false,error:"Attendance history permission required"},403);
 const url=new URL(request.url),month=url.searchParams.get("month")||hrmWorkDate(Date.now(),await readHrmTimeZone(env.DB)).slice(0,7);
 if(!monthValid(month))return json({success:false,error:"Month must be YYYY-MM"},400);
 const team=manage&&url.searchParams.get("scope")==="team";
 const sourceFilter=url.searchParams.get("source")||"all";
 if(!["all","Mobile GPS","ZKTeco","Hikvision"].includes(sourceFilter))return json({success:false,error:"Unknown attendance source"},400);
 const query=`SELECT e.id,e.staff_id,s.name AS staff_name,e.occurred_at,e.punch_type,e.source,e.processing_status,e.latitude,e.longitude,e.location_accuracy,
 d.device_name,d.device_uid,d.branch_name,d.location_name,e.selfie_r2_key,e.raw_payload_json
 FROM hrm_attendance_events e JOIN staff s ON s.id=e.staff_id
 LEFT JOIN hrm_attendance_devices d ON d.id=e.device_id
 WHERE substr(${attendanceWorkDateSql("e.")},1,7)=? AND (?='all' OR e.source=?)
 AND (e.staff_id=? OR (?=1 AND (?=1 OR EXISTS(
  SELECT 1 FROM staff_branch_scopes viewer JOIN staff_branch_scopes member
  ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
  WHERE viewer.staff_id=? AND member.staff_id=e.staff_id))))
 ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1000`;
 const rs=await env.DB.prepare(query).bind(month,sourceFilter,sourceFilter,s.staffId,team?1:0,admin(s)?1:0,s.staffId).all<EventRow>();
 const records=(rs.results||[]).map(r=>{
  let note:any={};try{if(r.raw_payload_json)note=JSON.parse(r.raw_payload_json);}catch{}
  return {id:r.id,staff_id:r.staff_id,staff_name:r.staff_name,occurred_at:r.occurred_at,punch_type:r.punch_type,source:r.source,processing_status:r.processing_status,
   latitude:r.latitude,longitude:r.longitude,accuracy_m:r.location_accuracy,device_name:r.device_name,device_uid:r.device_uid,branch_name:r.branch_name,location_name:r.location_name,
   attendance_site:typeof note?.attendance_location==="string"?note.attendance_location:null,
   location_verification:typeof note?.location_verification==="string"?note.location_verification:null,
   gps_review_reason:typeof note?.gps_review_reason==="string"?note.gps_review_reason:null,
   external_employee_id:typeof note?.external_employee_id==="string"?note.external_employee_id:null,selfie_url:r.selfie_r2_key?"/api/hrm/selfie/"+r.id:null};
 });
 const totals={mobile:0,device:0,pending:0,accepted:0,uniqueDays:new Set<string>(),uniqueEmployees:new Set<number>()};
 for(const r of records){if(r.source==="Mobile GPS")totals.mobile++;else totals.device++;
  if(r.processing_status==="processed"){totals.accepted++;totals.uniqueDays.add(r.staff_id+":"+r.occurred_at.slice(0,10));}
  else totals.pending++;totals.uniqueEmployees.add(r.staff_id);
 }
 if(url.searchParams.get("format")==="csv"){
  if(!admin(s)&&!hasPermission(s,"hrm.attendance.export"))return json({success:false,error:"Attendance export permission required"},403);
  const table=[["Event ID","Staff ID","Employee","Date / time (BDT)","Punch","Source","Device","Device ID","Branch","Location","Mobile GPS site","Latitude","Longitude","Accuracy meters","Processing status"],...records.map(r=>[r.id,r.staff_id,r.staff_name,r.occurred_at,r.punch_type,r.source,r.device_name,r.device_uid,r.branch_name,r.location_name,r.attendance_site,r.latitude,r.longitude,r.accuracy_m,r.processing_status])];
  const csv="\uFEFF"+table.map(cols=>cols.map(csvCell).join(",")).join("\r\n");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.attendance.events.export','hrm','attendance_month',?,?)").bind(s.staffId,month,JSON.stringify({scope:team?"team":"self",count:records.length,source:sourceFilter})).run();
  return new Response(csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-Attendance-Origin-'+month+'.csv"',"Cache-Control":"private, no-store"}});
 }
 return json({success:true,month,scope:team?"team":"self",canManage:manage,canReview:admin(s),canExport:admin(s)||hasPermission(s,"hrm.attendance.export"),records,
  summary:{totalEvents:records.length,mobileEvents:totals.mobile,deviceEvents:totals.device,processedEvents:totals.accepted,pendingReview:totals.pending,uniqueStaffDays:totals.uniqueDays.size,uniqueStaff:totals.uniqueEmployees.size},
  note:"Both sources retain individual punch events; the daily attendance record counts staff/day once. Device events require an enrolled trusted connector. Reports show only authentic received records."});
}

export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({success:false,error:"Invalid request"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s))return json({success:false,error:"Only an administrator may review mobile attendance punches."},403);
 let payload:unknown;try{payload=await request.json();}catch{return json({success:false,error:"Invalid review request"},400);}
 if(!payload||typeof payload!=="object")return json({success:false,error:"Invalid review request"},400);
 const input=payload as Record<string,unknown>,eventId=Number(input.event_id),decision=input.decision,note=String(input.note||"").trim();
 if(!Number.isSafeInteger(eventId)||eventId<=0||!["approve","reject"].includes(String(decision)))return json({success:false,error:"Choose a valid pending punch and review action."},400);
 if(!note||note.length>500)return json({success:false,error:"Enter a review note of 1–500 characters."},400);
 const event=await env.DB.prepare("SELECT id,staff_id,occurred_at,punch_type,source,processing_status,latitude,longitude,location_accuracy,raw_payload_json FROM hrm_attendance_events WHERE id=? LIMIT 1").bind(eventId).first<{id:number;staff_id:number;occurred_at:string;punch_type:string;source:string;processing_status:string;latitude:number|null;longitude:number|null;location_accuracy:number|null;raw_payload_json:string|null}>();
 if(!event)return json({success:false,error:"Attendance punch not found."},404);
 if(event.source!=="Mobile GPS")return json({success:false,error:"This review action is only for Mobile GPS punches."},400);
 if(event.processing_status!=="pending")return json({success:false,error:"This punch has already been reviewed or is no longer pending."},409);
 const day=attendanceEventWorkDate(event),nextStatus=decision==="approve"?"processed":"rejected";
 let reconciliation:{reconciled?:boolean;needsReview?:boolean;reason?:string;locked?:boolean}={reconciled:false};
 if(decision==="approve"){
  const locked=await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(event.staff_id,day.slice(0,7)).first();
  if(locked)return json({success:false,error:"Approved or paid payroll is locked. Reject this uncertain punch or ask Payroll to follow its locked-period procedure."},409);
  const conflict=await env.DB.prepare("SELECT id FROM employee_attendance WHERE staff_id=? AND date=? AND lower(status) IN ('absent','leave','on_leave') LIMIT 1").bind(event.staff_id,day).first();
  if(conflict)return json({success:false,error:"An existing leave/absence record blocks approval. Resolve it through the HR attendance workflow first."},409);
  const dayData=await env.DB.prepare("SELECT check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=? LIMIT 1").bind(event.staff_id,day).first<{check_in:string|null;check_out:string|null}>();
  const events=await env.DB.prepare("SELECT id,occurred_at,punch_type FROM hrm_attendance_events WHERE staff_id=? AND "+attendanceWorkDateSql()+"=? AND (processing_status='processed' OR id=?) ORDER BY julianday(occurred_at),id").bind(event.staff_id,day,event.id).all<{id:number;occurred_at:string;punch_type:string}>();
  const sequence=[...(events.results||[])];
  if(dayData?.check_in&&!sequence.some(row=>row.punch_type==="check_in"))sequence.push({id:-1,occurred_at:dayData.check_in,punch_type:"check_in"});
  if(dayData?.check_out&&!sequence.some(row=>row.punch_type==="check_out"))sequence.push({id:-2,occurred_at:dayData.check_out,punch_type:"check_out"});
  sequence.sort((a,b)=>Date.parse(a.occurred_at)-Date.parse(b.occurred_at)||a.id-b.id);
  let hasIn=false,breakOpen=false,hasOut=false,invalid="";
  for(const row of sequence){
   if(row.punch_type==="check_in"){if(hasIn||hasOut){invalid="A check-in already exists for this day." ;break;}hasIn=true;}
   else if(row.punch_type==="break_start"){if(!hasIn||breakOpen||hasOut){invalid="Lunch Out must follow one check-in and must not repeat.";break;}breakOpen=true;}
   else if(row.punch_type==="break_end"){if(!breakOpen||hasOut){invalid="Lunch In needs one earlier open Lunch Out.";break;}breakOpen=false;}
   else if(row.punch_type==="check_out"){if(!hasIn||breakOpen||hasOut){invalid="Check-out must follow check-in and any Lunch In.";break;}hasOut=true;}
  }
  if(invalid)return json({success:false,error:invalid},409);
  if(!hasIn)return json({success:false,error:"A verified or previously approved Check In is required before approving this punch."},409);
 }
 let previous:any={};try{const parsed=event.raw_payload_json?JSON.parse(event.raw_payload_json):{};if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))previous=parsed;else previous={original_metadata:parsed};}catch{previous={unparsed_original_metadata:event.raw_payload_json};}
 const reviewedAt=new Date().toISOString();
 const review={decision:String(decision),note,reviewed_by_staff_id:s.staffId,reviewed_at:reviewedAt};
 const nextPayload=JSON.stringify({...previous,attendance_review:review});
 const actionName=decision==="approve"?"hrm.attendance.event.approve":"hrm.attendance.event.reject";
 const after=JSON.stringify({event_id:event.id,staff_id:event.staff_id,punch_type:event.punch_type,occurred_at:event.occurred_at,source:event.source,previous_status:event.processing_status,processing_status:nextStatus,location_accuracy_m:event.location_accuracy,note,reviewed_at:reviewedAt});
 const committed=await env.DB.batch([
  env.DB.prepare("UPDATE hrm_attendance_events SET processing_status=?,raw_payload_json=? WHERE id=? AND processing_status='pending'").bind(nextStatus,nextPayload,event.id),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,'hrm','attendance_event',?,? WHERE EXISTS(SELECT 1 FROM hrm_attendance_events WHERE id=? AND processing_status=? AND raw_payload_json=?)").bind(s.staffId,actionName,String(event.id),after,event.id,nextStatus,nextPayload)
 ]);
 if(Number(committed[0]?.meta?.changes||0)!==1)return json({success:false,error:"The punch changed while this page was open. Refresh and review its latest status."},409);
 if(decision==="approve"){
  try{reconciliation=await reconcileAttendanceDay(env.DB,event.staff_id,day);}
  catch{reconciliation={reconciled:false,needsReview:true,reason:"Daily attendance could not be refreshed after approval."};}
 }
 return json({success:true,event_id:event.id,processing_status:nextStatus,reconciled:Boolean(reconciliation.reconciled),requires_follow_up:Boolean(reconciliation.needsReview),message:decision==="approve"?"Punch approved. Daily attendance was recalculated from verified events.":"Punch rejected; it will not affect payroll attendance."});
}
