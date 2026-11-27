import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { attendancePunchDay, attendanceWorkDateSql, readHrmTimeZone, reconcileAttendanceDay } from "../lib/hrm-attendance-reconcile.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {hrmWorkDate,hrmLocalStamp,HRM_CHECKOUT_COOLDOWN_SECONDS,HRM_MAX_SHIFT_MILLISECONDS,precedingHrmDate,hrmCheckoutCooldownRemaining} from "../lib/hrm-punch-state";
const json=(value:unknown,status=200,headers:Record<string,string>={})=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store",...headers}});
const admin=(s:any)=>s.role==="admin"||s.role==="super_admin";
const haversineMeters=(aLat:number,aLon:number,bLat:number,bLon:number)=>{
 const rad=Math.PI/180,latDelta=(bLat-aLat)*rad,lonDelta=(bLon-aLon)*rad;
 const v=Math.sin(latDelta/2)**2+Math.cos(aLat*rad)*Math.cos(bLat*rad)*Math.sin(lonDelta/2)**2;
 return 6371000*2*Math.asin(Math.min(1,Math.sqrt(v)));
};
async function monthlyAttendance({request,context}:LoaderFunctionArgs){
 if(!["GET","HEAD"].includes(request.method))return json({success:false,error:"Method not allowed"},405,{Allow:"GET, HEAD, POST"});
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request,false,{throwOnError:true});
 if(!session)return json({success:false,error:"Authentication required"},401);
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return json({success:false,error:"Staff Attendance permission not granted. Ask Admin to allow hrm.attendance.self for your assigned role.",required_permission:"hrm.attendance.self"},403);
 const zone=await readHrmTimeZone(env.DB),now=Date.now(),today=hrmWorkDate(now,zone);
 const month=new URL(request.url).searchParams.get("month")||today.slice(0,7);
 if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))return json({success:false,error:"Invalid month"},400);
 const daySql=attendanceWorkDateSql();
 const [rows,punches,shiftDate]=await Promise.all([
  env.DB.prepare("SELECT id,staff_id,date,check_in,check_out,status,gross_hours,break_minutes,work_hours,overtime_hours FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=? ORDER BY date DESC LIMIT 40").bind(session.staffId,month).all(),
  env.DB.prepare("SELECT id,occurred_at,punch_type,source,processing_status,"+daySql+" AS work_date FROM hrm_attendance_events WHERE staff_id=? AND substr("+daySql+",1,7)=? ORDER BY julianday(occurred_at) DESC,id DESC LIMIT 160").bind(session.staffId,month).all(),
  attendancePunchDay(env.DB,session.staffId,"check_out",now,zone)
 ]);
 const previous=shiftDate===today?null:await env.DB.prepare("SELECT id,staff_id,date,check_in,check_out,status,gross_hours,break_minutes,work_hours,overtime_hours FROM employee_attendance WHERE staff_id=? AND date=? AND check_out IS NULL").bind(session.staffId,shiftDate).first();
 const previousPunches=previous?await env.DB.prepare("SELECT id,occurred_at,punch_type,source,processing_status,"+daySql+" AS work_date FROM hrm_attendance_events WHERE staff_id=? AND "+daySql+"=? ORDER BY julianday(occurred_at) DESC,id DESC LIMIT 40").bind(session.staffId,shiftDate).all():null;
 return json({success:true,timezone:zone,current_day:today,month,attendance:rows.results||[],punches:punches.results||[],open_previous_shift:previous?{attendance:previous,punches:previousPunches?.results||[]}:null});
}
export async function loader(args:LoaderFunctionArgs){
 try{return await monthlyAttendance(args);}catch{
  return json({success:false,error:"Attendance report temporarily unavailable. Retry shortly.",retryable:true},503);
 }
}
async function recordAttendance({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405,{Allow:"GET, HEAD, POST"});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Staff Attendance permission not granted. Ask Admin to allow hrm.attendance.self for your assigned role.",required_permission:"hrm.attendance.self"},{status:403});
 const envWithFiles=env as AuthEnv & {CUSTOMER_DOCUMENTS?:R2Bucket};
 if(!envWithFiles.CUSTOMER_DOCUMENTS)return Response.json({success:false,error:"Private attendance selfie storage is unavailable. Contact HR."},{status:503});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().startsWith("multipart/form-data"))return Response.json({success:false,error:"A fresh camera selfie is required with each Mobile GPS punch."},{status:415});
 const length=Number(request.headers.get("Content-Length")||0);
 if(length>1024*1024)return Response.json({success:false,error:"Selfie request exceeds 1 MB"},{status:413});
 let body:FormData;try{body=await request.formData();}catch{return Response.json({success:false,error:"Invalid attendance form"},{status:400});}
 const get=(name:string)=>body.get(name);
 const selfie=get("selfie");
 if(!(selfie instanceof File)||selfie.type!=="image/jpeg"||selfie.size<1000||selfie.size>650000)return Response.json({success:false,error:"Take a fresh JPEG selfie between 1 KB and 650 KB."},{status:400});
 const photoBytes=new Uint8Array(await selfie.arrayBuffer());
 if(photoBytes[0]!==0xff||photoBytes[1]!==0xd8||photoBytes[2]!==0xff||photoBytes[photoBytes.length-2]!==0xff||photoBytes[photoBytes.length-1]!==0xd9)return Response.json({success:false,error:"Selfie file is not a valid JPEG image"},{status:400});
 const capturedAt=Number(get("selfie_captured_at"));
 if(!Number.isFinite(capturedAt)||Date.now()-capturedAt>120000||capturedAt>Date.now()+30000)return Response.json({success:false,error:"Please take a new selfie within two minutes of attendance."},{status:400});
 const punch=String(get("punch_type")||"");if(!["check_in","check_out","break_start","break_end"].includes(punch))return Response.json({success:false,error:"Choose Check-in, Lunch Out, Lunch In or Check-out."},{status:400});
 const lat=Number(get("latitude")),lon=Number(get("longitude")),accuracy=Number(get("accuracy"));
 if(!Number.isFinite(lat)||lat < -90||lat>90||!Number.isFinite(lon)||lon < -180||lon>180||!Number.isFinite(accuracy)||accuracy<=0||accuracy>10000)return Response.json({success:false,error:"A fresh GPS reading is required; readings too weak to locate your phone cannot be saved."},{status:400});
 const fixTime=Number(get("position_timestamp"));
 const ageMs=Date.now()-fixTime;
 if(!Number.isFinite(fixTime)||!Number.isFinite(ageMs)||ageMs < -30000||ageMs > 120000)
  return Response.json({success:false,error:"A fresh GPS fix from the past two minutes is required. Enable location and retry."},{status:400});
 const sites=await env.DB.prepare("SELECT id,name,latitude,longitude,radius_m FROM hrm_attendance_locations l WHERE is_active=1 AND (?=1 OR l.branch_id IS NULL OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=l.branch_id)) ORDER BY radius_m ASC,id LIMIT 300").bind(admin(session)?1:0,session.staffId).all<{id:number;name:string;latitude:number;longitude:number;radius_m:number}>();
 const siteChecks=(sites.results||[]).map(site=>({...site,distance:haversineMeters(lat,lon,Number(site.latitude),Number(site.longitude))}));
 const verifiedSite=siteChecks.find(site=>accuracy<=Math.min(150,site.radius_m)&&site.distance+accuracy<=Number(site.radius_m));
 const approximateSite=verifiedSite?null:siteChecks
  .filter(site=>site.distance<=Number(site.radius_m)+Math.min(accuracy,250))
  .sort((a,b)=>a.distance-b.distance)[0];
 const matched=verifiedSite||approximateSite||null;
 const reviewSite=matched||siteChecks.slice().sort((a,b)=>a.distance-b.distance)[0]||null;
 const locationVerification=verifiedSite?"verified":matched?"approximate":"unverified";
 const locationNeedsReview=!verifiedSite;
 const locationReviewReason=!siteChecks.length?"no_approved_site":!matched?"outside_approved_site":!verifiedSite?"approximate_gps":null;
 const now=Date.now(),zone=await readHrmTimeZone(env.DB),today=hrmWorkDate(now,zone);
 const date=await attendancePunchDay(env.DB,session.staffId,punch,now,zone),stamp=hrmLocalStamp(now,zone);
 if(punch==="check_in"&&await attendancePunchDay(env.DB,session.staffId,"check_out",now,zone)!==today)return json({success:false,error:"Close the previous open shift before starting a new one.",current_day:today},409);
 const ip=request.headers.get("CF-Connecting-IP")||"unknown",ua=(request.headers.get("User-Agent")||"").slice(0,512);
 const prior=await env.DB.prepare("SELECT check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=? LIMIT 1").bind(session.staffId,date).first<{check_in:string|null;check_out:string|null}>();
 if(punch==="check_in"&&prior?.check_in)return json({success:false,error:"আজ Check In আগেই রেকর্ড হয়েছে। আবার Check In করা যাবে না।"},409);
 if(punch!=="check_in"){
  if(!prior?.check_in)return json({success:false,error:"Lunch ও Check-out-এর আগে Check-in থাকতে হবে।"},409);
  if(prior.check_out)return json({success:false,error:"এই শিফটের Check-out আগেই সম্পন্ন হয়েছে।"},409);
  if(punch==="check_out"){
   if(get("checkout_confirmed")!=="1")return json({success:false,error:"Confirm Check Out before submitting."},400);
   const confirmedDate=get("checkout_work_date");
   if(confirmedDate&&confirmedDate!==date)return json({success:false,error:"The shift changed. Refresh and confirm Check Out again."},409);
   const remaining=hrmCheckoutCooldownRemaining(prior.check_in,now);
   if(remaining)return json({success:false,error:"Wait at least one minute after Check In before checking out.",retry_after_seconds:remaining},409,{"Retry-After":String(remaining)});
  }
  const daily=await env.DB.prepare("SELECT punch_type FROM hrm_attendance_events WHERE staff_id=? AND processing_status='processed' AND "+attendanceWorkDateSql()+"=? ORDER BY julianday(occurred_at),id").bind(session.staffId,date).all<{punch_type:string}>();
  let breakOpen=false;
  for(const item of daily.results||[]){
   if(item.punch_type==="break_start")breakOpen=true;
   if(item.punch_type==="break_end")breakOpen=false;
  }
  if(punch==="break_start"&&breakOpen)return json({success:false,error:"Lunch Out দেওয়া আছে—Lunch In দিন।"},409);
  if(punch==="break_end"&&!breakOpen)return json({success:false,error:"Lunch In দেওয়ার জন্য একটি খোলা Lunch Out থাকতে হবে।"},409);
  if(punch==="check_out"&&breakOpen)return json({success:false,error:"Lunch চলছে, আগে Lunch In দিন।"},409);
 }
 const locked=await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status IN ('approved','paid') LIMIT 1").bind(session.staffId,date.slice(0,7)).first();
 const manualConflict=await env.DB.prepare("SELECT id FROM employee_attendance WHERE staff_id=? AND date=? AND lower(status) IN ('absent','leave','on_leave') LIMIT 1").bind(session.staffId,date).first();
 const status=locked||manualConflict||locationNeedsReview?"pending":"processed";
 const metadata=JSON.stringify({attendance_location_id:reviewSite?.id??null,attendance_location:reviewSite?.name??null,location_verification:locationVerification,gps_accuracy_m:accuracy,site_distance_m:reviewSite?Number(reviewSite.distance.toFixed(1)):null,site_radius_m:reviewSite?Number(reviewSite.radius_m):null,gps_fix_age_ms:ageMs,gps_review_reason:locationReviewReason,origin:"browser_geolocation",attendance_work_date:date,client_user_agent:ua,selfie_required:true});
 const digestBytes=new Uint8Array(await crypto.subtle.digest("SHA-256",photoBytes));
 const sha256=Array.from(digestBytes,b=>b.toString(16).padStart(2,"0")).join("");
 const suffix=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
 const selfieKey="hrm/selfies/"+session.staffId+"/"+date.slice(0,7)+"/"+suffix+".jpg";
 try{await envWithFiles.CUSTOMER_DOCUMENTS.put(selfieKey,photoBytes,{httpMetadata:{contentType:"image/jpeg"},customMetadata:{source:"Mobile GPS",staff:String(session.staffId),sha256}});}
 catch{return Response.json({success:false,error:"Could not save private selfie evidence. Attendance was not recorded."},{status:503});}
 let inserted;
 try{
  const daySql=attendanceWorkDateSql();
  const guarded= punch==="check_out"?
   " AND EXISTS (SELECT 1 FROM employee_attendance a WHERE a.staff_id=? AND a.date=? AND a.check_out IS NULL AND julianday(a.check_in)<=julianday(?))"+
   " AND COALESCE((SELECT punch_type FROM hrm_attendance_events WHERE staff_id=? AND "+daySql+"=? AND punch_type IN ('break_start','break_end') AND processing_status IN ('processed','pending') ORDER BY julianday(occurred_at) DESC,id DESC LIMIT 1),'')<>'break_start'"+
   " AND NOT EXISTS (SELECT 1 FROM hrm_attendance_events WHERE staff_id=? AND "+daySql+"=? AND punch_type='break_end' AND processing_status='pending')"
   :"";
  const guardArgs=punch==="check_out"?[session.staffId,date,new Date(now-HRM_CHECKOUT_COOLDOWN_SECONDS*1000).toISOString(),session.staffId,date,session.staffId,date]:[];
  const switchGuard=punch!=="check_in"&&date!==today?" AND NOT EXISTS (SELECT 1 FROM employee_attendance WHERE staff_id=? AND date=? AND check_in IS NOT NULL)":"";
  const switchArgs=switchGuard?[session.staffId,today]:[];
  const openGuard=punch==="check_in"?" AND NOT EXISTS (SELECT 1 FROM employee_attendance a WHERE a.staff_id=? AND a.date=? AND a.check_in IS NOT NULL AND a.check_out IS NULL AND lower(a.status) NOT IN ('absent','leave','on_leave') AND julianday(a.check_in)>=julianday(?) AND julianday(a.check_in)<=julianday(?))":"";
  const openArgs=openGuard?[session.staffId,precedingHrmDate(today),new Date(now-HRM_MAX_SHIFT_MILLISECONDS).toISOString(),new Date(now).toISOString()]:[];
  inserted=await env.DB.prepare("INSERT INTO hrm_attendance_events(device_id,staff_id,occurred_at,punch_type,source,latitude,longitude,location_accuracy,raw_payload_json,processing_status,selfie_r2_key,selfie_sha256,selfie_captured_at) SELECT NULL,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM hrm_attendance_events WHERE staff_id=? AND source='Mobile GPS' AND punch_type=? AND "+daySql+"=?)"+guarded+switchGuard+openGuard)
   .bind(session.staffId,stamp,punch,"Mobile GPS",lat,lon,accuracy,metadata,status,selfieKey,sha256,new Date(capturedAt).toISOString(),session.staffId,punch,date,...guardArgs,...switchArgs,...openArgs).run();
 }catch{
  await envWithFiles.CUSTOMER_DOCUMENTS.delete(selfieKey).catch(()=>{});
  return Response.json({success:false,error:"Attendance could not be saved; the selfie upload was rolled back."},{status:500});
 }
 if(Number(inserted.meta?.changes||0)!==1){
  await envWithFiles.CUSTOMER_DOCUMENTS.delete(selfieKey).catch(()=>{});
  return Response.json({success:false,error:"The shift changed or this punch is already recorded. Refresh attendance before trying again."},{status:409});
 }
 const result=status==="processed"?await reconcileAttendanceDay(env.DB,session.staffId,date,zone):{reconciled:false,needsReview:true};
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,punch,"hrm","employee_attendance",String(session.staffId)+":"+date,JSON.stringify({punch_type:punch,at:stamp,latitude:lat,longitude:lon,accuracy,attendance_location_id:reviewSite?.id??null,attendance_location:reviewSite?.name??null,location_verification:locationVerification,gps_review_reason:locationReviewReason,site_distance_m:reviewSite?Number(reviewSite.distance.toFixed(1)):null,site_radius_m:reviewSite?Number(reviewSite.radius_m):null,gps_age_ms:ageMs,ip,user_agent:ua,source:"Mobile GPS",status,reconciled:result.reconciled,selfie_sha256:sha256,selfie_stored:true})).run();
 return Response.json({success:true,message:status==="pending"?"GPS Punch saved for HR review; finalized payroll and prior attendance were unchanged.":punch==="check_in"?"GPS Check-in saved.":punch==="check_out"?"GPS Check-out saved.":punch==="break_start"?"Lunch Out saved.":"Lunch In saved. Break time recorded.",at:stamp,location:reviewSite?.name||"Location needs review",location_verification:locationVerification,gps_accuracy_m:accuracy,site_distance_m:reviewSite?Number(reviewSite.distance.toFixed(1)):null,site_radius_m:reviewSite?Number(reviewSite.radius_m):null,source:"Mobile GPS",reconciled:result.reconciled,selfie_saved:true,requires_review:status==="pending"},{status:status==="pending"?202:200,headers:{"Cache-Control":"no-store"}});
}

export async function action(args:ActionFunctionArgs){
 try{return await recordAttendance(args);}catch{
  return json({success:false,error:"Attendance is temporarily unavailable. Refresh before retrying.",retryable:true},503);
 }
}
