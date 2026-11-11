import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
const json=(error:string,status:number)=>Response.json({success:false,error},{status,headers:{"Cache-Control":"no-store"}});
export async function loader({request,context,params}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv & {CUSTOMER_DOCUMENTS?:R2Bucket};
 const staff=await getStaffSession(env,request);
 if(!staff)return json("Authentication required",401);
 const eventId=Number(params.eventId);
 if(!Number.isSafeInteger(eventId)||eventId<=0)return json("Selfie not found",404);
 const canViewOthers=staff.role==="admin"||staff.role==="super_admin"||hasPermission(staff,"hrm.attendance.events.view");
 const row=await env.DB.prepare("SELECT e.id,e.staff_id,e.source,e.selfie_r2_key FROM hrm_attendance_events e WHERE e.id=?").bind(eventId).first<{id:number;staff_id:number;source:string;selfie_r2_key:string|null}>();
 if(!row||row.source!=="Mobile GPS"||!row.selfie_r2_key?.startsWith("hrm/selfies/"))return json("Selfie not found",404);
 if(row.staff_id!==staff.staffId){
  if(!canViewOthers)return json("Selfie access denied",403);
  if(staff.role!=="admin"&&staff.role!=="super_admin"){
   const authorized=await env.DB.prepare("SELECT 1 AS allowed FROM staff_branch_scopes viewer JOIN staff_branch_scopes member ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE viewer.staff_id=? AND member.staff_id=? LIMIT 1").bind(staff.staffId,row.staff_id).first();
   if(!authorized)return json("Selfie outside authorized Branch/POP",403);
  }
 }
 if(!env.CUSTOMER_DOCUMENTS)return json("Private attendance storage unavailable",503);
 const image=await env.CUSTOMER_DOCUMENTS.get(row.selfie_r2_key);
 if(!image)return json("Selfie not found",404);
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.attendance.selfie.view','hrm','attendance_event',?,?)").bind(staff.staffId,String(eventId),JSON.stringify({owner_staff_id:row.staff_id})).run();
 const h=new Headers({"Content-Type":"image/jpeg","Content-Disposition":'inline; filename="attendance-selfie.jpg"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox","Referrer-Policy":"no-referrer"});
 return new Response(image.body,{headers:h});
}
