import type { ActionFunctionArgs } from "react-router";
import { getStaffSession,isSameOrigin,readSessionToken,sessionCookie,type AuthEnv } from "../lib/auth.server";
import {clientSessionCookie,getClientSession,readClientSessionToken} from "../lib/client-auth.server";

export async function action({request,context}:ActionFunctionArgs){
 const headers=new Headers({"Cache-Control":"no-store"});
 if(request.method!=="POST")return Response.json({success:false},{status:405,headers});
 if(!isSameOrigin(request))return Response.json({success:false},{status:403,headers});
 const env=context.cloudflare.env as AuthEnv;
 const isClient=new URL(request.url).pathname.startsWith("/api/client/");
 try {
   const session=isClient?await getClientSession(env,request,{touch:true,throwOnError:true}):await getStaffSession(env,request,true,{throwOnError:true});
   if(!session)return Response.json({success:false,should_logout:true},{status:401,headers});
   const token=isClient?readClientSessionToken(request):readSessionToken(request);
   if(token&&!request.headers.has("Authorization"))headers.set("Set-Cookie",isClient?clientSessionCookie(token):sessionCookie(token));
   return Response.json({success:true},{headers});
 } catch {
   return Response.json({success:false,retryable:true},{status:503,headers});
 }
}

