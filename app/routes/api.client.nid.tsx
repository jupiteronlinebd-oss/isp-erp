import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { decryptNid, maskNid } from "../lib/nid-encryption.server";
import { getClientSession, verifyClientCredentials } from "../lib/client-auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv & { NID_ENCRYPTION_KEY?: string };
  const session=await getClientSession(env,request);
  if(!session) return Response.json({success:false,error:"Client authentication required"},{status:401,headers:{"Cache-Control":"no-store"}});
  const row=await env.DB.prepare("SELECT nid_number_ciphertext FROM customers WHERE id=?").bind(session.customerId).first<{nid_number_ciphertext:string|null}>();
  if(!row?.nid_number_ciphertext) return Response.json({success:true,available:false,maskedNid:null},{headers:{"Cache-Control":"no-store"}});
  try {
    const value=await decryptNid(row.nid_number_ciphertext,env.NID_ENCRYPTION_KEY);
    await env.DB.prepare("INSERT INTO customer_nid_access_logs(customer_id,access_type) VALUES(?,'masked_view')").bind(session.customerId).run();
    return Response.json({success:true,available:true,maskedNid:maskNid(value)},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return Response.json({success:false,error:"NID is temporarily unavailable. Please contact support."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  if(request.method!=="POST"||!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request"},{status:403,headers:{"Cache-Control":"no-store"}});
  const env=context.cloudflare.env as AuthEnv & { NID_ENCRYPTION_KEY?: string };
  const session=await getClientSession(env,request);
  if(!session) return Response.json({success:false,error:"Client authentication required"},{status:401,headers:{"Cache-Control":"no-store"}});
  let body:unknown;
  try { body=await request.json(); } catch { return Response.json({success:false,error:"Invalid request body"},{status:400}); }
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const password=typeof (body as {password?:unknown}).password==="string"?(body as {password:string}).password:"";
  if(!password||password.length>256) return Response.json({success:false,error:"Enter your portal password to verify your identity."},{status:400});
  const attemptKey="client-auth:nid-attempt:"+session.customerId;
  const attempts=Number(await env.CACHE.get(attemptKey)||0);
  if(attempts>=5) return Response.json({success:false,error:"Too many verification attempts. Try again in 15 minutes."},{status:429,headers:{"Cache-Control":"no-store","Retry-After":"900"}});
  const verifiedId=await verifyClientCredentials(env,session.clientCode,password);
  if(!verifiedId||verifiedId!==session.customerId){
    await env.CACHE.put(attemptKey,String(attempts+1),{expirationTtl:900});
    return Response.json({success:false,error:"Password verification failed."},{status:401,headers:{"Cache-Control":"no-store"}});
  }
  await env.CACHE.delete(attemptKey);
  const row=await env.DB.prepare("SELECT nid_number_ciphertext FROM customers WHERE id=?").bind(session.customerId).first<{nid_number_ciphertext:string|null}>();
  if(!row?.nid_number_ciphertext) return Response.json({success:false,error:"NID is not available in the portal yet."},{status:404,headers:{"Cache-Control":"no-store"}});
  try {
    const value=await decryptNid(row.nid_number_ciphertext,env.NID_ENCRYPTION_KEY);
    await env.DB.prepare("INSERT INTO customer_nid_access_logs(customer_id,access_type) VALUES(?,'full_reveal')").bind(session.customerId).run();
    return Response.json({success:true,nid:value},{headers:{"Cache-Control":"no-store","Pragma":"no-cache"}});
  } catch {
    return Response.json({success:false,error:"NID is temporarily unavailable. Please contact support."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
}
