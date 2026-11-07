import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
function allowed(session:any, permission:string){return session.role==="admin"||session.role==="super_admin"||hasPermission(session,permission);}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.devices.view"))return Response.json({success:false,error:"HRM device view permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT id,device_name,vendor,model,serial_number,device_uid,branch_name,location_name,connection_mode,status,last_sync_at,created_at FROM hrm_attendance_devices ORDER BY device_name").all();
 return Response.json({success:true,devices:results||[]},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.devices.manage"))return Response.json({success:false,error:"HRM device management permission required"},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 const name=typeof body?.device_name==="string"?body.device_name.trim().slice(0,100):"";
 const vendor=String(body?.vendor||"");
 const uid=typeof body?.device_uid==="string"?body.device_uid.trim().slice(0,120):"";
 const model=typeof body?.model==="string"?body.model.trim().slice(0,100):"";
 const serial=typeof body?.serial_number==="string"?body.serial_number.trim().slice(0,120):"";
 const branch=typeof body?.branch_name==="string"?body.branch_name.trim().slice(0,100):"";
 const location=typeof body?.location_name==="string"?body.location_name.trim().slice(0,150):"";
 if(!name||!uid||!["ZKTeco","Hikvision","Mobile GPS","Other"].includes(vendor))return Response.json({success:false,error:"Device name, unique Device ID and supported vendor are required."},{status:400});
 try{
  await env.DB.prepare("INSERT INTO hrm_attendance_devices(device_name,vendor,model,serial_number,device_uid,branch_name,location_name,connection_mode,status,created_by) VALUES(?,?,?,?,?,?,?,?,'pending',?)").bind(name,vendor,model||null,serial||null,uid,branch||null,location||null,vendor==="Mobile GPS"?"mobile_gps":"on_premise_agent",session.staffId).run();
  return Response.json({success:true,message:"Device registered. It remains Pending until a secure connector is enrolled and sends a verified test event."});
 }catch(error){return Response.json({success:false,error:"Device ID already exists or could not be saved."},{status:409});}
}
