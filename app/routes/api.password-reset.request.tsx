import type { ActionFunctionArgs } from "react-router";
import { digestHex, isSameOrigin } from "../lib/auth.server";
import { isSmsModuleEnabled } from "../lib/sms";
type Env = { DB:D1Database; CACHE:KVNamespace; RESEND_API_KEY?:string; EMAIL_FROM?:string; APP_BASE_URL?:string; SMS_GATEWAY_URL?:string; SMS_GATEWAY_TOKEN?:string };
const generic={success:true,message:"If the account details match, recovery instructions will be sent."};
function hex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as Env;
 let body:any; try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request"},{status:400});}
 const channel=body?.channel==="mobile"?"mobile":"email";
 const identity=typeof body?.identity==="string"?body.identity.trim().slice(0,254):"";
 if(!identity) return Response.json({success:false,error:"Enter your email or mobile number."},{status:400});
 if(channel==="mobile"&&(!await isSmsModuleEnabled(env.DB)||!env.SMS_GATEWAY_URL||!env.SMS_GATEWAY_TOKEN)) return Response.json({success:false,error:"Mobile recovery will be enabled after the SMS Gateway is connected. Please use Email recovery for now."},{status:503,headers:{"Cache-Control":"no-store"}});
 if(channel==="email"&&(!env.RESEND_API_KEY||!env.EMAIL_FROM)) return Response.json({success:false,error:"Email recovery is not configured yet. Please contact the system administrator."},{status:503,headers:{"Cache-Control":"no-store"}});
 const ip=request.headers.get("CF-Connecting-IP")||"unknown";
 const identityHash=await digestHex(channel+"|"+identity.toLowerCase());
 const ipHash=await digestHex("reset-ip|"+ip);
 const key="auth:reset:"+ipHash+":"+identityHash;
 const count=Number(await env.CACHE.get(key)||0);
 if(count>=5) return Response.json({success:false,error:"Too many requests. Try again later."},{status:429,headers:{"Retry-After":"900","Cache-Control":"no-store"}});
 await env.CACHE.put(key,String(count+1),{expirationTtl:900});
 const staff=channel==="email"
  ? await env.DB.prepare("SELECT id,name,email,phone FROM staff WHERE lower(email)=lower(?) AND is_active=1 LIMIT 1").bind(identity).first<any>()
  : await (async()=>{const digits=identity.replace(/\D/g,"");const local=digits.startsWith("00880")?"0"+digits.slice(5):digits.startsWith("880")?"0"+digits.slice(3):digits;const intl=local.startsWith("0")?"880"+local.slice(1):local;return env.DB.prepare("SELECT id,name,email,phone FROM staff WHERE replace(replace(replace(phone,'+',''),' ',''),'-','') IN (?,?,?) AND is_active=1 LIMIT 1").bind(digits,local,intl).first<any>();})();
 if(!staff) return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
 const raw=hex(crypto.getRandomValues(new Uint8Array(32)));
 const tokenHash=await digestHex(raw);
 await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL").bind(staff.id).run();
 await env.DB.prepare("INSERT INTO staff_password_resets(staff_id,channel,token_hash,expires_at) VALUES(?,?,?,datetime('now','+5 minutes'))").bind(staff.id,channel,tokenHash).run();
 const base=(env.APP_BASE_URL||new URL(request.url).origin).replace(/\/$/,"");
 if(channel==="email"){
  if(!env.RESEND_API_KEY||!env.EMAIL_FROM) return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
  const url=base+"/forgot-password?token="+encodeURIComponent(raw);
  const sent=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:env.EMAIL_FROM,to:[staff.email],subject:"JupiterBD ERP password reset",html:"<p>Hello "+String(staff.name||"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]!))+",</p><p>Use the secure link below to reset your password. It expires in 5 minutes and can only be used once.</p><p><a href=\""+url+"\">Reset password</a></p><p>If you did not request this, ignore this email.</p>"})});
  if(!sent.ok){await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE token_hash=?").bind(tokenHash).run();return Response.json(generic,{headers:{"Cache-Control":"no-store"}});}
 }else{
  if(!env.SMS_GATEWAY_URL||!env.SMS_GATEWAY_TOKEN||!staff.phone) return Response.json({success:false,error:"Mobile recovery is not active yet. Please use Email recovery until the SMS Gateway is connected."},{status:503,headers:{"Cache-Control":"no-store"}});
  const otp=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,"0");
  const otpHash=await digestHex("mobile-reset|"+staff.id+"|"+otp);
  await env.DB.prepare("UPDATE staff_password_resets SET token_hash=? WHERE token_hash=?").bind(otpHash,tokenHash).run();
  // The master switch may change after creating the reset challenge.
  if(!await isSmsModuleEnabled(env.DB)){
   await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE token_hash=?").bind(otpHash).run();
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  const sent=await fetch(env.SMS_GATEWAY_URL,{method:"POST",headers:{"Authorization":"Bearer "+env.SMS_GATEWAY_TOKEN,"Content-Type":"application/json"},body:JSON.stringify({to:staff.phone,message:"Your JupiterBD ERP password reset OTP is "+otp+". It expires in 5 minutes."})}).catch(()=>null);
  if(!sent?.ok){await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE token_hash=?").bind(otpHash).run();return Response.json({success:false,error:"SMS could not be sent. Please try Email recovery."},{status:503});}
 }
 return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
}
