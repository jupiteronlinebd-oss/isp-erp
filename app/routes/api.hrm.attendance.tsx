import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "../lib/auth.server";

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const isAdmin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const mayPunch=(s:StaffSession)=>isAdmin(s)||hasPermission(s,"hrm.attendance.self");
type Site={id:number;name:string;latitude:number;longitude:number;radius_m:number;max_accuracy_meters:number};
const metresBetween=(aLat:number,aLon:number,bLat:number,bLon:number)=>{
 const rad=Math.PI/180,dy=(bLat-aLat)*rad,dx=(bLon-aLon)*rad;
 const h=Math.sin(dy/2)**2+Math.cos(aLat*rad)*Math.cos(bLat*rad)*Math.sin(dx/2)**2;
 return 6371000*2*Math.asin(Math.min(1,Math.sqrt(h)));
};

export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!mayPunch(s))return json({success:false,error:"Attendance permission required"},403);
 const month=new URL(request.url).searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
 if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))return json({success:false,error:"Invalid month"},400);
 const rows=await env.DB.prepare("SELECT id,staff_id,date,check_in,check_out,status,work_hours,overtime_hours FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=? ORDER BY date DESC LIMIT 40").bind(s.staffId,month).all();
 return json({success:true,attendance:rows.results||[]});
}

export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!mayPunch(s))return json({success:false,error:"Attendance permission required"},403);
 let body:Record<string,unknown>;
 try{const b=await request.json();if(!b||Array.isArray(b)||typeof b!=="object")throw Error();body=b as Record<string,unknown>;}catch{return json({success:false,error:"Valid JSON required"},400);}
 const punch=body.punch_type;
 if(punch!=="check_in"&&punch!=="check_out")return json({success:false,error:"Choose check-in or check-out"},400);
 const lat=body.latitude,lon=body.longitude,accuracy=body.accuracy,fixTime=body.position_timestamp;
 if(typeof lat!=="number"||!Number.isFinite(lat)||lat< -90||lat>90||
    typeof lon!=="number"||!Number.isFinite(lon)||lon< -180||lon>180||
    typeof accuracy!=="number"||!Number.isFinite(accuracy)||accuracy<=0||accuracy>1000)
   return json({success:false,error:"Fresh precise device GPS coordinates required"},400);
 const age=Date.now()-Number(fixTime);
 if(typeof fixTime!=="number"||!Number.isFinite(fixTime)||age< -30000||age>120000)
   return json({success:false,error:"GPS location expired. Obtain a new fix and retry."},400);

 const now=new Date(),bdt=new Date(now.getTime()+6*3600000).toISOString();
 const date=bdt.slice(0,10),at=bdt.replace("Z","+06:00"),ip=(request.headers.get("CF-Connecting-IP")||"unknown").slice(0,100);
 const ua=(request.headers.get("User-Agent")||"").slice(0,512);
 const sites=await env.DB.prepare(
  "SELECT l.id,l.name,l.latitude,l.longitude,l.radius_m,l.max_accuracy_meters FROM hrm_attendance_locations l " +
  "JOIN hrm_attendance_location_staff grant_for_staff ON grant_for_staff.location_id=l.id AND grant_for_staff.staff_id=? " +
  "WHERE l.is_active=1 AND (?=1 OR l.branch_id IS NULL OR EXISTS(" +
  "SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=l.branch_id)) ORDER BY l.id LIMIT 300"
 ).bind(s.staffId,isAdmin(s)?1:0,s.staffId).all<Site>();
 const ranked=(sites.results||[]).map(site=>({site,distance:metresBetween(lat,lon,Number(site.latitude),Number(site.longitude))}))
   .sort((a,b)=>a.distance-b.distance);
 const accepted=ranked.find(p=>accuracy<=Number(p.site.max_accuracy_meters)&&p.distance+accuracy<=Number(p.site.radius_m));
 const nearest=ranked[0];
 async function attempt(outcome:"accepted"|"rejected",reason:string,locationId:number|null,distance:number|null){
  await env.DB.prepare("INSERT INTO hrm_attendance_location_attempts(staff_id,punch_type,occurred_at,gps_timestamp,latitude,longitude,accuracy_meters,location_id,distance_meters,outcome,reason,ip,user_agent) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
   .bind(s.staffId,punch,at,new Date(fixTime).toISOString(),lat,lon,accuracy,locationId,distance===null?null:Number(distance.toFixed(2)),outcome,reason,ip,ua).run();
 }
 if(!accepted){
  const reason=ranked.length===0?"no_assigned_approved_location":"outside_approved_location_or_low_accuracy";
  await attempt("rejected",reason,nearest?.site.id||null,nearest?.distance??null);
  return json({success:false,error:ranked.length===0?
   "No approved attendance location is assigned to you. Contact Admin/HR.":
   "Outside your approved attendance location or GPS accuracy too low. Please retry from an authorized location."},403);
 }
 const prior=await env.DB.prepare("SELECT id,check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=? LIMIT 1")
  .bind(s.staffId,date).first<{id:number;check_in:string|null;check_out:string|null}>();
 if(punch==="check_in"&&prior?.check_in)return json({success:false,error:"Today's check-in is already recorded."},409);
 if(punch==="check_out"&&!prior?.check_in)return json({success:false,error:"Check in before checking out."},409);
 if(punch==="check_out"&&prior?.check_out)return json({success:false,error:"Today's check-out is already recorded."},409);
 let write:D1PreparedStatement;
 if(punch==="check_in"){
  // Plain INSERT makes a concurrent duplicate fail the entire D1 batch, not just the daily row.
  write=env.DB.prepare("INSERT INTO employee_attendance(staff_id,date,check_in,status,notes) VALUES(?,?,?,'present','Approved mobile GPS punch')").bind(s.staffId,date,at);
 }else{
  const start=Date.parse(prior!.check_in!);
  if(!Number.isFinite(start)||start>now.getTime())return json({success:false,error:"Recorded check-in time needs HR review."},409);
  const hours=Math.max(0,(now.getTime()-start)/3600000);
  const rule=await env.DB.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>();
  const dailyHours=Number(rule?.standard_work_hours||8);
  const overtime=Math.max(0,hours-dailyHours);
  write=env.DB.prepare("UPDATE employee_attendance SET check_out=?,work_hours=?,overtime_hours=? WHERE staff_id=? AND date=? AND check_out IS NULL AND check_in IS NOT NULL")
   .bind(at,Number(hours.toFixed(2)),Number(overtime.toFixed(2)),s.staffId,date);
 }
 const eventId="mobile:"+s.staffId+":"+date+":"+punch;
 // The daily row, source event, accepted GPS audit and action log must commit together.
 // The unique mobile event key rejects a concurrent replay inside the same transaction.
 try{
  const results=await env.DB.batch([
   write,
   env.DB.prepare("INSERT INTO hrm_attendance_events(device_id,external_event_id,staff_id,occurred_at,punch_type,source,latitude,longitude,location_accuracy,raw_payload_json,processing_status) VALUES(NULL,?,?,?,?,?,?,?,?,?,'processed')")
    .bind(eventId,s.staffId,at,punch,"Mobile GPS",lat,lon,accuracy,JSON.stringify({location_id:accepted.site.id,location_name:accepted.site.name,distance_m:Math.round(accepted.distance),gps_age_ms:age})),
   env.DB.prepare("INSERT INTO hrm_attendance_location_attempts(staff_id,punch_type,occurred_at,gps_timestamp,latitude,longitude,accuracy_meters,location_id,distance_meters,outcome,reason,ip,user_agent) VALUES(?,?,?,?,?,?,?,?,?,'accepted','within_approved_geofence',?,?)")
    .bind(s.staffId,punch,at,new Date(fixTime).toISOString(),lat,lon,accuracy,accepted.site.id,Number(accepted.distance.toFixed(2)),ip,ua),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'hrm','employee_attendance',?,?)")
    .bind(s.staffId,"hrm.attendance."+punch,String(s.staffId)+":"+date,JSON.stringify({source:"Mobile GPS",location_id:accepted.site.id,location:accepted.site.name,accuracy_m:accuracy,gps_age_ms:age,ip}))
  ]);
  if(Number(results[0]?.meta.changes||0)!==1)return json({success:false,error:"Attendance was updated elsewhere. Contact HR for review."},409);
 }catch{
  return json({success:false,error:"Attendance could not be saved or duplicate punch detected. Refresh and retry."},409);
 }
 return json({success:true,message:punch==="check_in"?"Check-in saved.":"Check-out saved.",at,location:accepted.site.name});
}
