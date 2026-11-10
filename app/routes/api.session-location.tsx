import type { ActionFunctionArgs } from "react-router";
import { getStaffSession,isSameOrigin,type AuthEnv } from "../lib/auth.server";

export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false},{status:405});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid origin"},{status:403});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return Response.json({success:false},{status:415});
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request,false);
 if(!session)return Response.json({success:false,error:"Unauthorized"},{status:401,headers:{"Cache-Control":"no-store"}});
 let body:unknown;try{body=await request.json();}catch{return Response.json({success:false},{status:400});}
 const data=body as Record<string,unknown>;
 const lat=data?.latitude,lon=data?.longitude,accuracy=data?.accuracy;
 if(typeof lat!=="number"||!Number.isFinite(lat)||lat < -90||lat>90||typeof lon!=="number"||!Number.isFinite(lon)||lon < -180||lon>180||typeof accuracy!=="number"||!Number.isFinite(accuracy)||accuracy<=0||accuracy>10000)return Response.json({success:false,error:"Invalid location"},{status:400});
 const ip=request.headers.get("CF-Connecting-IP")||"unknown",ua=(request.headers.get("User-Agent")||"").slice(0,512);
 await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy) VALUES(?,'location_update',?,?,?,?,?)").bind(session.staffId,ip,ua,lat,lon,accuracy).run();
 return Response.json({success:true},{headers:{"Cache-Control":"no-store"}});
}
