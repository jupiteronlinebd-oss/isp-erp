import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { reconcileAttendanceDay } from "../lib/hrm-attendance-reconcile.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
const admin=(s:any)=>s.role==="admin"||s.role==="super_admin";
const haversineMeters=(aLat:number,aLon:number,bLat:number,bLon:number)=>{
 const rad=Math.PI/180,latDelta=(bLat-aLat)*rad,lonDelta=(bLon-aLon)*rad;
 const v=Math.sin(latDelta/2)**2+Math.cos(aLat*rad)*Math.cos(bLat*rad)*Math.sin(lonDelta/2)**2;
 return 6371000*2*Math.asin(Math.min(1,Math.sqrt(v)));
};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Attendance permission required"},{status:403});
 const url=new URL(request.url);const month=url.searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
 if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))return Response.json({success:false,error:"Invalid month"},{status:400});
 const {results}=await env.DB.prepare("SELECT id,staff_id,date,check_in,check_out,status,gross_hours,break_minutes,work_hours,overtime_hours FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=? ORDER BY date DESC LIMIT 40").bind(session.staffId,month).all();
 const events=await env.DB.prepare(`SELECT e.id,e.occurred_at,e.punch_type,e.source,e.processing_status,p.id AS selfie_id
 FROM hrm_attendance_events e LEFT JOIN hrm_attendance_selfies p ON p.event_id=e.id
 WHERE e.staff_id=? AND substr(e.occurred_at,1,7)=?
 ORDER BY e.occurred_at DESC,e.id DESC LIMIT 150`).bind(session.staffId,month).all();
 return Response.json({success:true,attendance:results||[],events:events.results||[]},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv & {CUSTOMER_DOCUMENTS:R2Bucket};const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Attendance permission required"},{status:403});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("multipart/form-data"))return Response.json({success:false,error:"Live selfie and GPS multipart form required for every Mobile Attendance punch"},{status:415});
 if(Number(request.headers.get("Content-Length")||0)>900000)return Response.json({success:false,error:"Attendance selfie upload is too large"},{status:413});
 let form:FormData;try{form=await request.formData();}catch{return Response.json({success:false,error:"Invalid attendance upload"},{status:400});}
 const selfie=form.get("selfie");
 if(!(selfie instanceof Blob)||selfie.type!=="image/jpeg"||selfie.size<1024||selfie.size>524288)return Response.json({success:false,error:"Capture a new JPG selfie using your device camera (max 512 KiB). Gallery uploads are not supported."},{status:400});
 const imageBytes=new Uint8Array(await selfie.arrayBuffer());
 if(imageBytes[0]!==255||imageBytes[1]!==216||imageBytes[2]!==255||imageBytes[imageBytes.length-2]!==255||imageBytes[imageBytes.length-1]!==217)return Response.json({success:false,error:"Selfie must be a valid JPEG image"},{status:400});
 const takenAt=Number(form.get("selfie_captured_at")),takenAge=Date.now()-takenAt;
 if(!Number.isFinite(takenAge)||takenAge< -30000||takenAge>120000)return Response.json({success:false,error:"Take a new selfie within 2 minutes before submitting attendance"},{status:400});
 const punch=form.get("punch_type");if(!["check_in","check_out","break_start","break_end"].includes(punch))return Response.json({success:false,error:"Choose Check-in, Lunch Out, Lunch In or Check-out."},{status:400});
 const lat=Number(form.get("latitude")),lon=Number(form.get("longitude")),accuracy=Number(form.get("accuracy"));
 if(!Number.isFinite(lat)||lat < -90||lat>90||!Number.isFinite(lon)||lon < -180||lon>180||!Number.isFinite(accuracy)||accuracy<=0||accuracy>1000)return Response.json({success:false,error:"Fresh precise location is required for attendance."},{status:400});
 const fixTime=Number(form.get("position_timestamp"));
 const ageMs=Date.now()-fixTime;
 if(!Number.isFinite(fixTime)||!Number.isFinite(ageMs)||ageMs < -30000||ageMs > 120000)
  return Response.json({success:false,error:"A fresh GPS fix from the past two minutes is required. Enable location and retry."},{status:400});
 const sites=await env.DB.prepare("SELECT id,name,latitude,longitude,radius_m FROM hrm_attendance_locations l WHERE is_active=1 AND (?=1 OR l.branch_id IS NULL OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=l.branch_id)) ORDER BY radius_m ASC,id LIMIT 300").bind(admin(session)?1:0,session.staffId).all<{id:number;name:string;latitude:number;longitude:number;radius_m:number}>();
 if(!sites.results.length)return Response.json({success:false,error:"No approved attendance location is configured for your branch. Ask HR to register a site."},{status:409});
 const matched=sites.results.find(site=>accuracy<=Math.min(150,site.radius_m)&&haversineMeters(lat,lon,Number(site.latitude),Number(site.longitude))+accuracy<=Number(site.radius_m));
 if(!matched)return Response.json({success:false,error:"You are outside your approved attendance location, or GPS accuracy is too low. Move closer and retry."},{status:403});
 const now=new Date();const localBangladesh=new Date(now.getTime()+6*60*60*1000).toISOString();const date=localBangladesh.slice(0,10);const stamp=localBangladesh.replace("Z","+06:00");const ip=request.headers.get("CF-Connecting-IP")||"unknown";const ua=(request.headers.get("User-Agent")||"").slice(0,512);
 const prior=await env.DB.prepare("SELECT check_in FROM employee_attendance WHERE staff_id=? AND date=? LIMIT 1").bind(session.staffId,date).first<{check_in:string|null}>();
 if(punch==="check_out"&&!prior?.check_in)return Response.json({success:false,error:"Check-out-এর আগে যেকোনো অনুমোদিত উৎস থেকে Check-in করতে হবে।"},{status:409});
 if(["break_start","break_end","check_out"].includes(punch)){
  if(!prior?.check_in)return Response.json({success:false,error:"Lunch বা Check-out-এর আগে Check-in করতে হবে।"},{status:409});
  const dayEvents=await env.DB.prepare("SELECT punch_type FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND substr(occurred_at,1,10)=? ORDER BY occurred_at,id").bind(session.staffId,date).all<{punch_type:string}>();
  let lunchOpen=false;
  for(const ev of dayEvents.results||[]){
   if(ev.punch_type==="break_start")lunchOpen=true;
   if(ev.punch_type==="break_end")lunchOpen=false;
  }
  if(punch==="break_start"&&(prior?.check_out||lunchOpen))return Response.json({success:false,error:prior?.check_out?"Check-out শেষ হওয়ার পর Lunch Out দেওয়া যাবে না।":"Lunch Out দেওয়া আছে; Lunch In দিন।"},{status:409});
  if(punch==="break_end"&&(!lunchOpen||prior?.check_out))return Response.json({success:false,error:"Lunch In দেওয়ার আগে Lunch Out থাকতে হবে এবং Check-out করা যাবে না।"},{status:409});
  if(punch==="check_out"&&lunchOpen)return Response.json({success:false,error:"Lunch চলছে। আগে Lunch In দিয়ে তারপর Check-out করুন।"},{status:409});
  if(punch==="check_out"&&prior?.check_out)return Response.json({success:false,error:"আজকের Check-out ইতোমধ্যে রেকর্ড হয়েছে।"},{status:409});
 }
 const locked=await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(session.staffId,date.slice(0,7)).first();
 const manualConflict=await env.DB.prepare("SELECT id FROM employee_attendance WHERE staff_id=? AND date=? AND lower(status) IN ('absent','leave','on_leave') LIMIT 1").bind(session.staffId,date).first();
 const status=locked||manualConflict?"pending":"processed";
 const metadata=JSON.stringify({attendance_location_id:matched.id,attendance_location:matched.name,gps_fix_age_ms:ageMs,origin:"browser_geolocation",client_user_agent:ua,selfie_required:true,selfie_capture_age_ms:takenAge});
 if(!env.CUSTOMER_DOCUMENTS)return Response.json({success:false,error:"Secure HR photo storage is not configured; attendance was not recorded"},{status:503});
 const selfieKey="hrm/selfies/"+session.staffId+"/"+date+"/"+crypto.randomUUID()+".jpg";
 try{await env.CUSTOMER_DOCUMENTS.put(selfieKey,imageBytes,{httpMetadata:{contentType:"image/jpeg"}});}
 catch{return Response.json({success:false,error:"Secure selfie storage unavailable; attendance was not recorded"},{status:503});}
 let eventId=0;
 try{
  const inserted=await env.DB.prepare("INSERT INTO hrm_attendance_events(device_id,staff_id,occurred_at,punch_type,source,latitude,longitude,location_accuracy,raw_payload_json,processing_status) SELECT NULL,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM hrm_attendance_events WHERE staff_id=? AND source='Mobile GPS' AND punch_type=? AND substr(occurred_at,1,10)=?)")
   .bind(session.staffId,stamp,punch,"Mobile GPS",lat,lon,accuracy,metadata,status,session.staffId,punch,date).run();
  if(Number(inserted.meta?.changes||0)!==1){
   await env.CUSTOMER_DOCUMENTS.delete(selfieKey);
   return Response.json({success:false,error:"আজকের একই ধরনের Mobile Punch আগেই নেওয়া হয়েছে; আবার Salary Day গণনা হবে না।"},{status:409});
  }
  eventId=Number(inserted.meta?.last_row_id);
  if(!Number.isSafeInteger(eventId)||eventId<=0)throw new Error("Event identifier unavailable");
  await env.DB.prepare("INSERT INTO hrm_attendance_selfies(event_id,staff_id,r2_key,mime_type,size_bytes) VALUES(?,?,?,'image/jpeg',?)")
   .bind(eventId,session.staffId,selfieKey,imageBytes.byteLength).run();
 }catch{
  if(eventId)await env.DB.prepare("DELETE FROM hrm_attendance_events WHERE id=? AND staff_id=? AND source='Mobile GPS'").bind(eventId,session.staffId).run().catch(()=>null);
  await env.CUSTOMER_DOCUMENTS.delete(selfieKey).catch(()=>null);
  return Response.json({success:false,error:"Attendance selfie could not be recorded safely; please retry"},{status:500});
 }
 const result=status==="processed"?await reconcileAttendanceDay(env.DB,session.staffId,date):{reconciled:false,needsReview:true};
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,punch,"hrm","employee_attendance",String(session.staffId)+":"+date,JSON.stringify({punch_type:punch,at:stamp,latitude:lat,longitude:lon,accuracy,attendance_location_id:matched.id,attendance_location:matched.name,gps_age_ms:ageMs,ip,user_agent:ua,source:"Mobile GPS",status,reconciled:result.reconciled})).run();
 return Response.json({success:true,message:status==="pending"?"GPS Punch saved for HR review; finalized payroll was unchanged.":punch==="check_in"?"GPS Check-in saved.":punch==="check_out"?"GPS Check-out saved.":punch==="break_start"?"Lunch Out saved. Break timer started.":"Lunch In saved. Break duration recorded.",at:stamp,location:matched.name,source:"Mobile GPS",reconciled:result.reconciled,requires_review:status==="pending"},{status:status==="pending"?202:200,headers:{"Cache-Control":"no-store"}});
}
