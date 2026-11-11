import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv,type StaffSession} from "../lib/auth.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const monthValid=(s:string)=>/^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
const csvCell=(v:unknown)=>{const s=String(v??"");return '"'+(/^[\s]*[=+@-]/.test(s)?"'"+s:s).replaceAll('"','""')+'"';};
type EventRow={id:number;staff_id:number;staff_name:string;occurred_at:string;punch_type:string;source:string;processing_status:string;latitude:number|null;longitude:number|null;location_accuracy:number|null;device_name:string|null;device_uid:string|null;branch_name:string|null;location_name:string|null;raw_payload_json:string|null;selfie_id:number|null};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 const manage=admin(s)||hasPermission(s,"hrm.attendance.events.view")||hasPermission(s,"hrm.attendance.report");
 const self=manage||hasPermission(s,"hrm.attendance.self")||hasPermission(s,"hrm.view");
 if(!self)return json({success:false,error:"Attendance history permission required"},403);
 const url=new URL(request.url),month=url.searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
 if(!monthValid(month))return json({success:false,error:"Month must be YYYY-MM"},400);
 const team=manage&&url.searchParams.get("scope")==="team";
 const sourceFilter=url.searchParams.get("source")||"all";
 if(!["all","Mobile GPS","ZKTeco","Hikvision"].includes(sourceFilter))return json({success:false,error:"Unknown attendance source"},400);
 const query=`SELECT e.id,e.staff_id,s.name AS staff_name,e.occurred_at,e.punch_type,e.source,e.processing_status,e.latitude,e.longitude,e.location_accuracy,
 d.device_name,d.device_uid,d.branch_name,d.location_name,e.raw_payload_json,selfie.id AS selfie_id
 FROM hrm_attendance_events e JOIN staff s ON s.id=e.staff_id
 LEFT JOIN hrm_attendance_devices d ON d.id=e.device_id
 LEFT JOIN hrm_attendance_selfies selfie ON selfie.event_id=e.id
 WHERE substr(e.occurred_at,1,7)=? AND (?='all' OR e.source=?)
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
   external_employee_id:typeof note?.external_employee_id==="string"?note.external_employee_id:null,selfie_id:r.selfie_id};
 });
 const totals={mobile:0,device:0,pending:0,accepted:0,uniqueDays:new Set<string>(),uniqueEmployees:new Set<number>()};
 for(const r of records){if(r.source==="Mobile GPS")totals.mobile++;else totals.device++;
  if(r.processing_status==="processed"){totals.accepted++;totals.uniqueDays.add(r.staff_id+":"+r.occurred_at.slice(0,10));}
  else totals.pending++;totals.uniqueEmployees.add(r.staff_id);
 }
 if(url.searchParams.get("format")==="csv"){
  if(!admin(s)&&!hasPermission(s,"hrm.attendance.export"))return json({success:false,error:"Attendance export permission required"},403);
  const table=[["Event ID","Staff ID","Employee","Date / time (BDT)","Punch","Source","Device","Device ID","Branch","Location","Mobile GPS site","Latitude","Longitude","Accuracy meters","Processing status","Selfie recorded"],...records.map(r=>[r.id,r.staff_id,r.staff_name,r.occurred_at,r.punch_type,r.source,r.device_name,r.device_uid,r.branch_name,r.location_name,r.attendance_site,r.latitude,r.longitude,r.accuracy_m,r.processing_status,r.selfie_id?"yes":"no"])];
  const csv="\uFEFF"+table.map(cols=>cols.map(csvCell).join(",")).join("\r\n");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.attendance.events.export','hrm','attendance_month',?,?)").bind(s.staffId,month,JSON.stringify({scope:team?"team":"self",count:records.length,source:sourceFilter})).run();
  return new Response(csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-Attendance-Origin-'+month+'.csv"',"Cache-Control":"private, no-store"}});
 }
 return json({success:true,month,scope:team?"team":"self",canManage:manage,canExport:admin(s)||hasPermission(s,"hrm.attendance.export"),records,
  summary:{totalEvents:records.length,mobileEvents:totals.mobile,deviceEvents:totals.device,processedEvents:totals.accepted,pendingReview:totals.pending,uniqueStaffDays:totals.uniqueDays.size,uniqueStaff:totals.uniqueEmployees.size},
  note:"Both sources retain individual punch events; the daily attendance record counts staff/day once. Device events require an enrolled trusted connector. Reports show only authentic received records."});
}
