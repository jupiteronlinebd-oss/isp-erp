import type { ActionFunctionArgs } from "react-router";
import { digestHex, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { allowsLegacySmsInstallation, generateSmsOtp, findUniqueLegacySmsStaff, legacySmsRecoveryPhone, isSmsModuleEnabled, mobileRecoveryGatewayUrl, reserveLegacySmsRecoveryQuota, legacySmsRecoveryRecipient, LEGACY_SMS_STAFF_PHONE_MATCH, SMS_MODULE_SETTING } from "../lib/sms";
type Env = AuthEnv & { RESEND_API_KEY?:string; EMAIL_FROM?:string; APP_BASE_URL?:string; SMS_GATEWAY_URL?:string; SMS_GATEWAY_TOKEN?:string };
const generic={success:true,message:"If the account details match, recovery instructions will be sent."};
function hex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as Env;
 let body:any; try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request"},{status:400});}
 const channel=body?.channel==="mobile"?"mobile":"email";
 const identity=typeof body?.identity==="string"?(channel==="mobile"?body.identity:body.identity.trim().slice(0,254)):"";
 if(!identity.trim()) return Response.json({success:false,error:"Enter your email or mobile number."},{status:400});
 const smsGatewayUrl=channel==="mobile"?mobileRecoveryGatewayUrl(env):null;
 if(channel==="mobile"&&(!smsGatewayUrl||!await isSmsModuleEnabled(env.DB))) return Response.json({success:false,error:"Mobile recovery will be enabled after the SMS Gateway is connected. Please use Email recovery for now."},{status:503,headers:{"Cache-Control":"no-store"}});
 if(channel==="email"&&(!env.RESEND_API_KEY||!env.EMAIL_FROM)) return Response.json({success:false,error:"Email recovery is not configured yet. Please contact the system administrator."},{status:503,headers:{"Cache-Control":"no-store"}});
 const ip=request.headers.get("CF-Connecting-IP")||"unknown";
 const mobileIdentity=channel==="mobile"&&identity.length<=254?legacySmsRecoveryPhone(identity):null;
 if(channel==="mobile"&&!mobileIdentity)return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
 if(channel==="mobile"&&mobileIdentity){
  // Reserve independent phone and IP quotas before any account lookup or send.
  let admitted:boolean;
  try{
   const keys=await Promise.all([digestHex("phone|"+mobileIdentity.local).then(v=>"auth:otp-issue:"+v),digestHex("ip|"+ip).then(v=>"auth:otp-issue:"+v)]);
   admitted=await reserveLegacySmsRecoveryQuota(env.DB,keys,"issue");
  }catch{
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  if(!admitted)return Response.json({success:false,error:"Too many requests. Try again later."},{status:429,headers:{"Retry-After":"900","Cache-Control":"no-store"}});
 }else{
  // Preserve existing email recovery rate-limit behavior.
  const identityHash=await digestHex(channel+"|"+identity.toLowerCase());
  const ipHash=await digestHex("reset-ip|"+ip);
  const key="auth:reset:"+ipHash+":"+identityHash;
  const count=Number(await env.CACHE.get(key)||0);
  if(count>=5) return Response.json({success:false,error:"Too many requests. Try again later."},{status:429,headers:{"Retry-After":"900","Cache-Control":"no-store"}});
  await env.CACHE.put(key,String(count+1),{expirationTtl:900});
 }
 const staff=channel==="email"
  ? await env.DB.prepare("SELECT id,name,email,phone FROM staff WHERE lower(email)=lower(?) AND is_active=1 LIMIT 1").bind(identity).first<any>()
  : await findUniqueLegacySmsStaff(env.DB,identity);
 if(!staff) return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
 const base=(env.APP_BASE_URL||new URL(request.url).origin).replace(/\/$/,"");
 if(channel==="email"){
  const raw=hex(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash=await digestHex(raw);
  await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND channel='email' AND used_at IS NULL").bind(staff.id).run();
  await env.DB.prepare("INSERT INTO staff_password_resets(staff_id,channel,token_hash,expires_at) VALUES(?,?,?,datetime('now','+5 minutes'))").bind(staff.id,channel,tokenHash).run();
  if(!env.RESEND_API_KEY||!env.EMAIL_FROM) return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
  const url=base+"/forgot-password?token="+encodeURIComponent(raw);
  const sent=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:env.EMAIL_FROM,to:[staff.email],subject:"JupiterBD ERP password reset",html:"<p>Hello "+String(staff.name||"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]!))+",</p><p>Use the secure link below to reset your password. It expires in 5 minutes and can only be used once.</p><p><a href=\""+url+"\">Reset password</a></p><p>If you did not request this, ignore this email.</p>"})});
  if(!sent.ok){await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE token_hash=?").bind(tokenHash).run();return Response.json(generic,{headers:{"Cache-Control":"no-store"}});}
 }else{
  if(!smsGatewayUrl||!env.SMS_GATEWAY_TOKEN||!staff.phone) return Response.json({success:false,error:"Mobile recovery is not active yet. Please use Email recovery until the SMS Gateway is connected."},{status:503,headers:{"Cache-Control":"no-store"}});
  // A malformed stored recipient must not create or send a recovery challenge.
  const recipient=legacySmsRecoveryRecipient(staff.phone);
  if(!recipient)return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
  let otp:string;
  try{otp=generateSmsOtp(6);}catch{
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  const otpHash=await digestHex("mobile-reset|"+staff.id+"|"+otp);
  // Reserve an opaque marker outside the digest namespace. Until provider
  // acceptance, the completion route cannot match any submitted six-digit OTP.
  const pendingHash="pending:"+hex(crypto.getRandomValues(new Uint8Array(32)));
  // Invalidate and reserve atomically: concurrent requests must not leave two
  // active mobile challenges. Never invalidate the independent email link here.
  let resetId:number;
  try{
   const reserved=await env.DB.batch([
    env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND channel='mobile' AND used_at IS NULL").bind(staff.id),
    env.DB.prepare("INSERT INTO staff_password_resets(staff_id,channel,token_hash,expires_at) VALUES(?,'mobile',?,datetime('now','+5 minutes'))").bind(staff.id,pendingHash)
   ]);
   // A pending challenge cannot be dispatched on an ambiguous reservation receipt.
   if(!Array.isArray(reserved)||reserved.length!==2||![0,1].every(i=>reserved[i]?.success===true&&Number.isSafeInteger(reserved[i]?.meta?.changes)&&reserved[i].meta.changes>=0)||reserved[1].meta.changes!==1)
    throw Error("Unconfirmed mobile recovery reservation");
   resetId=reserved[1].meta.last_row_id;
   if(!Number.isSafeInteger(resetId)||resetId<=0)throw Error("Missing mobile recovery reservation ID");
  }catch{
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  // Revoke the exact reservation, never another request with the same OTP hash.
  const revokeReservation=()=>env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=? AND staff_id=? AND channel='mobile' AND token_hash=? AND used_at IS NULL").bind(resetId,staff.id,pendingHash).run();
  // Recheck account and exact reservation after the write. A newer request,
  // staff deactivation or phone reassignment must not dispatch a stale OTP.
  let reservationCurrent=false;
  try{
   if(allowsLegacySmsInstallation(env)&&mobileIdentity){
    const currentStaff=await findUniqueLegacySmsStaff(env.DB,identity);
    if(currentStaff&&currentStaff.id===staff.id&&legacySmsRecoveryRecipient(currentStaff.phone)===recipient&&await isSmsModuleEnabled(env.DB)&&allowsLegacySmsInstallation(env)){
     const {digits,local,intl,dial}=mobileIdentity;
     const active=await env.DB.prepare(`SELECT id FROM staff_password_resets WHERE id=? AND staff_id=? AND channel='mobile' AND token_hash=? AND used_at IS NULL AND expires_at>datetime('now') AND EXISTS (SELECT 1 FROM staff WHERE id=? AND is_active=1 AND phone=?) AND (SELECT COUNT(*) FROM staff WHERE ${LEGACY_SMS_STAFF_PHONE_MATCH})=1 AND EXISTS (SELECT 1 FROM settings WHERE key=? AND value='1')`).bind(resetId,staff.id,pendingHash,staff.id,currentStaff.phone,digits,local,intl,dial,SMS_MODULE_SETTING).first();
     reservationCurrent=!!active&&allowsLegacySmsInstallation(env);
    }
   }
  }catch{/* Fail closed if the current account or challenge cannot be verified. */}
  if(!reservationCurrent){
   await revokeReservation();
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  let delivered=false;
  try{
   const sent=await fetch(smsGatewayUrl,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10_000),headers:{"Authorization":"Bearer "+env.SMS_GATEWAY_TOKEN,"Content-Type":"application/json"},body:JSON.stringify({to:recipient,message:"Your JupiterBD ERP password reset OTP is "+otp+". It expires in 5 minutes."})});
   delivered=sent.ok;
  }catch{/* Revoke on transport errors, including timeouts and forbidden redirects. */}
  if(!delivered){await revokeReservation();return Response.json({success:false,error:"SMS could not be sent. Please try Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});}
  // A 2xx provider response is submission acceptance, not handset delivery.
  // Activate only the exact still-current marker, original deadline, unique
  // active recipient and persisted master switch. Never revive a newer reset.
  let activated=false;
  try{
   if(allowsLegacySmsInstallation(env)&&mobileIdentity){
    const currentStaff=await findUniqueLegacySmsStaff(env.DB,identity);
    if(currentStaff&&currentStaff.id===staff.id&&legacySmsRecoveryRecipient(currentStaff.phone)===recipient&&await isSmsModuleEnabled(env.DB)&&allowsLegacySmsInstallation(env)){
     const {digits,local,intl,dial}=mobileIdentity;
     const result=await env.DB.prepare(`UPDATE staff_password_resets SET token_hash=? WHERE id=? AND staff_id=? AND channel='mobile' AND token_hash=? AND used_at IS NULL AND expires_at>datetime('now') AND EXISTS (SELECT 1 FROM staff WHERE id=? AND is_active=1 AND phone=?) AND (SELECT COUNT(*) FROM staff WHERE ${LEGACY_SMS_STAFF_PHONE_MATCH})=1 AND EXISTS (SELECT 1 FROM settings WHERE key=? AND value='1')`)
      .bind(otpHash,resetId,staff.id,pendingHash,staff.id,currentStaff.phone,digits,local,intl,dial,SMS_MODULE_SETTING).run();
     activated=result?.success===true&&result?.meta?.changes===1;
    }
   }
  }catch{/* The pending marker stays unverifiable if activation fails. */}
  if(!activated){
   // An ambiguous activation receipt may mean the digest was already stored.
   // Revoke only this exact challenge, whether still pending or activated.
   // Cleanup is best effort; an unavailable DB does not prove revocation.
   try{
    await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=? AND staff_id=? AND channel='mobile' AND token_hash IN (?,?) AND used_at IS NULL").bind(resetId,staff.id,pendingHash,otpHash).run();
   }catch{/* Do not report an unconfirmed activation as successful. */}
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
 }
 return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
}
