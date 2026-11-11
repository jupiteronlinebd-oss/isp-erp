import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"private, no-store"}});
export async function loader({request,context,params}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv & {CUSTOMER_DOCUMENTS:R2Bucket};
 const session=await getStaffSession(env,request);
 if(!session)return json({success:false,error:"Authentication required"},401);
 const selfieId=Number(params.id);
 if(!Number.isSafeInteger(selfieId)||selfieId<=0)return json({success:false,error:"Invalid photo ID"},400);
 const photo=await env.DB.prepare("SELECT id,staff_id,r2_key,mime_type,size_bytes FROM hrm_attendance_selfies WHERE id=?").bind(selfieId).first<{id:number;staff_id:number;r2_key:string;mime_type:string;size_bytes:number}>();
 if(!photo)return json({success:false,error:"Not found"},404);
 const admin=session.role==="admin"||session.role==="super_admin";
 const own=photo.staff_id===session.staffId&&(admin||hasPermission(session,"hrm.attendance.self"));
 const reviewer=admin||hasPermission(session,"hrm.attendance.events.view");
 if(!own&&!reviewer)return json({success:false,error:"Attendance photo permission required"},403);
 if(!own&&!admin){
  const member=await env.DB.prepare(`SELECT 1 AS allowed FROM staff_branch_scopes reviewer
   JOIN staff_branch_scopes subject ON reviewer.branch_id=subject.branch_id
   AND (reviewer.pop_id IS NULL OR reviewer.pop_id=subject.pop_id)
   WHERE reviewer.staff_id=? AND subject.staff_id=? LIMIT 1`).bind(session.staffId,photo.staff_id).first();
  if(!member)return json({success:false,error:"Photo outside permitted staff scope"},403);
 }
 if(!env.CUSTOMER_DOCUMENTS)return json({success:false,error:"Secure HR photo storage unavailable"},503);
 const object=await env.CUSTOMER_DOCUMENTS.get(photo.r2_key);
 if(!object)return json({success:false,error:"Photo not found in private storage"},404);
 return new Response(object.body,{headers:{"Content-Type":"image/jpeg","Cache-Control":"private, no-store","Content-Disposition":"inline; filename=attendance-selfie.jpg","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}});
}
