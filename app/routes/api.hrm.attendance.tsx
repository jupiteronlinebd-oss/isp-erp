import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
const admin=(s:any)=>s.role==="admin"||s.role==="super_admin";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Attendance permission required"},{status:403});
 const url=new URL(request.url);const month=url.searchParams.get("month")||new Date().toISOString().slice(0,7);
 if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))return Response.json({success:false,error:"Invalid month"},{status:400});
 const {results}=await env.DB.prepare("SELECT id,staff_id,date,check_in,check_out,status,work_hours,overtime_hours FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=? ORDER BY date DESC LIMIT 40").bind(session.staffId,month).all();
 return Response.json({success:true,attendance:results||[]},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Attendance permission required"},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 const punch=body?.punch_type;if(!["check_in","check_out"].includes(punch))return Response.json({success:false,error:"Choose check-in or check-out."},{status:400});
 const lat=Number(body.latitude),lon=Number(body.longitude),accuracy=Number(body.accuracy);
 if(!Number.isFinite(lat)||lat < -90||lat>90||!Number.isFinite(lon)||lon < -180||lon>180||!Number.isFinite(accuracy)||accuracy<=0||accuracy>1000)return Response.json({success:false,error:"Fresh precise location is required for attendance."},{status:400});
 const now=new Date();const localBangladesh=new Date(now.getTime()+6*60*60*1000).toISOString();const date=localBangladesh.slice(0,10);const stamp=localBangladesh.replace("Z","+06:00");const ip=request.headers.get("CF-Connecting-IP")||"unknown";const ua=(request.headers.get("User-Agent")||"").slice(0,512);
 const existing=await env.DB.prepare("SELECT id,check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=? LIMIT 1").bind(session.staffId,date).first<any>();
 if(punch==="check_in"&&existing?.check_in)return Response.json({success:false,error:"আজকের Check-in ইতোমধ্যে রেকর্ড হয়েছে।"},{status:409});
 if(punch==="check_out"&&!existing?.check_in)return Response.json({success:false,error:"Check-out-এর আগে Check-in করতে হবে।"},{status:409});
 if(punch==="check_out"&&existing?.check_out)return Response.json({success:false,error:"আজকের Check-out ইতোমধ্যে রেকর্ড হয়েছে।"},{status:409});
 if(punch==="check_in"){
  await env.DB.prepare("INSERT INTO employee_attendance(staff_id,date,check_in,status,notes) VALUES(?,?,?,'present',?) ON CONFLICT(staff_id,date) DO UPDATE SET check_in=excluded.check_in,status='present',notes=COALESCE(employee_attendance.notes,'') || ?").bind(session.staffId,date,stamp,"GPS attendance check-in","").run();
 }else{
  const start=new Date(existing.check_in).getTime();const hours=Math.max(0,(now.getTime()-start)/3600000);const overtime=Math.max(0,hours-8);
  await env.DB.prepare("UPDATE employee_attendance SET check_out=?,work_hours=?,overtime_hours=? WHERE staff_id=? AND date=? AND check_out IS NULL").bind(stamp,Number(hours.toFixed(2)),Number(overtime.toFixed(2)),session.staffId,date).run();
 }
 await env.DB.prepare("INSERT INTO hrm_attendance_events(device_id,staff_id,occurred_at,punch_type,source,latitude,longitude,location_accuracy,processing_status) VALUES(NULL,?,?,?,?,?,?,?,'processed')").bind(session.staffId,stamp,punch,"Mobile GPS",lat,lon,accuracy).run();
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,punch,"hrm","employee_attendance",String(session.staffId)+":"+date,JSON.stringify({punch_type:punch,at:stamp,latitude:lat,longitude:lon,accuracy,ip,user_agent:ua})).run();
 return Response.json({success:true,message:punch==="check_in"?"Check-in saved.":"Check-out saved.",at:stamp},{headers:{"Cache-Control":"no-store"}});
}
