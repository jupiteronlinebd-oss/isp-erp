import type { LoaderFunctionArgs } from "react-router";
import { getAdminSession,hasPermission,type AuthEnv } from "../lib/auth.server";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getAdminSession(env,request);
 if(!session)return Response.json({success:false,error:"Unauthorized"},{status:401,headers:{"Cache-Control":"no-store"}});
 if(session.role!=="admin"&&session.role!=="super_admin"&&!hasPermission(session,"security.activity.view"))return Response.json({success:false,error:"Forbidden"},{status:403,headers:{"Cache-Control":"no-store"}});
 const {results}=await env.DB.prepare("SELECT a.id,a.staff_id,COALESCE(s.name,'Unknown / unavailable') AS staff_name,COALESCE(s.email,'') AS staff_email,a.event_type,a.ip_address,a.user_agent,a.latitude,a.longitude,a.location_accuracy,a.created_at FROM staff_login_activity a LEFT JOIN staff s ON s.id=a.staff_id ORDER BY a.id DESC LIMIT 200").all();
 return Response.json({success:true,events:results},{headers:{"Cache-Control":"no-store"}});
}
