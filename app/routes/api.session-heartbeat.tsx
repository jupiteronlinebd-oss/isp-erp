import type { ActionFunctionArgs } from "react-router";
import { getStaffSession,type AuthEnv } from "../lib/auth.server";
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false},{status:405});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request,true);
 if(!session)return Response.json({success:false,error:"Session expired"},{status:401,headers:{"Cache-Control":"no-store"}});
 return Response.json({success:true},{headers:{"Cache-Control":"no-store"}});
}
