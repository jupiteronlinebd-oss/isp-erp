import type { ActionFunctionArgs } from "react-router";
import { digestHex,hashPassword,isSameOrigin } from "../lib/auth.server";
import { LEGACY_SMS_STAFF_PHONE_MATCH, allowsLegacySmsInstallation, findUniqueLegacySmsStaff, legacySmsRecoveryPhone, reserveLegacySmsRecoveryQuota } from "../lib/sms";
type Env={DB:D1Database;CACHE:KVNamespace;PAYMENT_POLICY_MODE?:unknown;PAYMENT_POLICY_TENANT_ID?:unknown;PAYMENT_POLICY_DB?:unknown};
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as Env;let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request"},{status:400});}
 const password=typeof body?.password==="string"?body.password:"";
 if(password.length<12||password.length>256)return Response.json({success:false,error:"Use a password of at least 12 characters."},{status:400});
 let reset:{id:number;staff_id:number}|null=null;
 let mobileStaff:{id:number;identity:string;phone:string;tokenHash:string;aliases:[string,string,string,string]}|null=null;
 if(body?.channel==="mobile"){
  // Legacy mobile reset rows have no tenant predicate, including on completion.
  if(!allowsLegacySmsInstallation(env))return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  const phone=typeof body?.identity==="string"?body.identity:"";
  const otp=typeof body?.otp==="string"?body.otp.trim():"";
  if(phone.length>254||!/^\d{6}$/.test(otp))return Response.json({success:false,error:"Enter the registered mobile number and six-digit OTP."},{status:400});
  const normalized=legacySmsRecoveryPhone(phone);
  if(!normalized)return Response.json({success:false,error:"Enter the registered mobile number and six-digit OTP."},{status:400});
  const {local}=normalized;
  const ip=request.headers.get("CF-Connecting-IP")||"unknown";
  // Same atomic reservation as issuance, with separate keys and a shorter window.
  let admitted=false;
  try{
   const attemptKeys=await Promise.all([digestHex("phone|"+local).then(v=>"auth:otp-complete:"+v),digestHex("ip|"+ip).then(v=>"auth:otp-complete:"+v)]);
   admitted=await reserveLegacySmsRecoveryQuota(env.DB,attemptKeys,"complete");
  }catch{
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  if(!admitted)return Response.json({success:false,error:"Too many OTP attempts. Request a new code later."},{status:429,headers:{"Retry-After":"300","Cache-Control":"no-store"}});
  const staff=await findUniqueLegacySmsStaff(env.DB,phone);
  if(!staff)return Response.json({success:false,error:"This reset link or OTP is invalid or expired."},{status:400});
  const otpHash=await digestHex("mobile-reset|"+staff.id+"|"+otp);
  mobileStaff={id:staff.id,identity:phone,phone:staff.phone,tokenHash:otpHash,aliases:[normalized.digits,normalized.local,normalized.intl,normalized.dial]};
  reset=await env.DB.prepare("SELECT id,staff_id FROM staff_password_resets WHERE staff_id=? AND channel='mobile' AND token_hash=? AND used_at IS NULL AND expires_at>datetime('now') ORDER BY id DESC LIMIT 1").bind(staff.id,otpHash).first<{id:number;staff_id:number}>();
 }else{
  const token=typeof body?.token==="string"?body.token:"";
  if(!/^[0-9a-f]{64}$/i.test(token))return Response.json({success:false,error:"This reset link is invalid or expired."},{status:400});
  const tokenHash=await digestHex(token);
  reset=await env.DB.prepare("SELECT id,staff_id FROM staff_password_resets WHERE token_hash=? AND channel='email' AND used_at IS NULL AND expires_at>datetime('now') LIMIT 1").bind(tokenHash).first<{id:number;staff_id:number}>();
 }
 if(!reset)return Response.json({success:false,error:"This reset link or OTP is invalid or expired."},{status:400});
 const hashed=await hashPassword(password);
 // Password hashing is asynchronous: verify the mobile account is still unique
 // and active, then fence the claim against a concurrent phone/account change.
 // Existing email recovery remains independent.
 if(mobileStaff){
  let current:Awaited<ReturnType<typeof findUniqueLegacySmsStaff>>;
  try{current=await findUniqueLegacySmsStaff(env.DB,mobileStaff.identity);}catch{
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  if(!current||current.id!==mobileStaff.id||current.phone!==mobileStaff.phone)return Response.json({success:false,error:"This reset link or OTP is invalid or expired."},{status:400,headers:{"Cache-Control":"no-store"}});
 }
 if(mobileStaff){
  // A unique consumed-token marker fences every statement in the D1 transaction.
  // Failed claims make all subsequent writes no-ops, and batch errors roll back
  // the claim along with the password and session-revocation fence.
  const marker=await digestHex("mobile-reset-consumed|"+crypto.randomUUID());
  const claimed="EXISTS (SELECT 1 FROM staff_password_resets WHERE id=? AND staff_id=? AND channel='mobile' AND token_hash=? AND used_at IS NOT NULL)";
  const args=[reset.id,reset.staff_id,marker] as const;
  let result:D1Result[];
  try{
   result=await env.DB.batch([
    env.DB.prepare(`UPDATE staff_password_resets SET used_at=datetime('now'),token_hash=? WHERE id=? AND staff_id=? AND channel='mobile' AND token_hash=? AND used_at IS NULL AND expires_at>datetime('now') AND EXISTS (SELECT 1 FROM staff WHERE id=? AND is_active=1 AND phone=?) AND (SELECT COUNT(*) FROM staff WHERE ${LEGACY_SMS_STAFF_PHONE_MATCH})=1 AND EXISTS (SELECT 1 FROM staff_auth WHERE staff_id=?)`).bind(marker,reset.id,reset.staff_id,mobileStaff.tokenHash,mobileStaff.id,mobileStaff.phone,...mobileStaff.aliases,reset.staff_id),
    env.DB.prepare(`UPDATE staff_auth SET password_hash=?,password_salt=?,iterations=? WHERE staff_id=? AND ${claimed}`).bind(hashed.passwordHash,hashed.passwordSalt,hashed.iterations,reset.staff_id,...args),
    env.DB.prepare(`INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,password_created_at) SELECT ?,?,datetime('now') WHERE ${claimed} ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=max(revoked_after_ms,excluded.revoked_after_ms),password_created_at=excluded.password_created_at,changed_at=datetime('now')`).bind(reset.staff_id,Date.now(),...args),
    env.DB.prepare(`UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL AND ${claimed}`).bind(reset.staff_id,...args),
    env.DB.prepare(`INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent) SELECT ?,'password_reset',?,? WHERE ${claimed}`).bind(reset.staff_id,request.headers.get("CF-Connecting-IP")||"unknown",(request.headers.get("User-Agent")||"").slice(0,512),...args)
   ]);
  }catch{
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
  // Do not acknowledge a password change until every authoritative batch receipt
  // is confirmed. Ambiguous receipts are not evidence of rollback or success.
  if(!Array.isArray(result)||result.length!==5||![0,1,2,3,4].every(i=>result[i]?.success===true&&Number.isSafeInteger(result[i]?.meta?.changes)&&result[i].meta.changes>=0))
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
  if(result[0].meta.changes===0&&result.every(receipt=>receipt.meta.changes===0))
   return Response.json({success:false,error:"This reset link or OTP is invalid or expired."},{status:400,headers:{"Cache-Control":"no-store"}});
  if(result[0].meta.changes!==1||result[1].meta.changes!==1||result[2].meta.changes!==1||result[4].meta.changes!==1)
   return Response.json({success:false,error:"Mobile recovery unavailable. Please use Email recovery."},{status:503,headers:{"Cache-Control":"no-store"}});
 }else{
  const result=await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=? AND used_at IS NULL AND expires_at>datetime('now')").bind(reset.id).run();
  if(!result.meta.changes)return Response.json({success:false,error:"This reset link or OTP has already been used."},{status:400});
  // Preserve the existing email recovery behavior.
  await env.DB.batch([
   env.DB.prepare("UPDATE staff_auth SET password_hash=?,password_salt=?,iterations=? WHERE staff_id=?").bind(hashed.passwordHash,hashed.passwordSalt,hashed.iterations,reset.staff_id),
   env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,password_created_at) VALUES(?,?,datetime('now')) ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=max(revoked_after_ms,excluded.revoked_after_ms),password_created_at=excluded.password_created_at,changed_at=datetime('now')").bind(reset.staff_id,Date.now()),
   env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL").bind(reset.staff_id)
  ]);
 }
 let cursor:string|undefined;
 // Mobile reset already committed the authoritative session fence and audit.
 // Cache cleanup is best effort for that path; do not delete unowned corrupt entries.
 try{
  do{const page=await env.CACHE.list({prefix:"auth:session:",cursor});cursor=page.list_complete?undefined:page.cursor;for(const item of page.keys){const raw=await env.CACHE.get(item.name);if(!raw)continue;try{if(Number(JSON.parse(raw).staffId)===Number(reset.staff_id))await env.CACHE.delete(item.name);}catch{if(!mobileStaff)await env.CACHE.delete(item.name);}}}while(cursor);
 }catch(error){if(!mobileStaff)throw error;}
 if(!mobileStaff)await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent) VALUES(?,'password_reset',?,?)").bind(reset.staff_id,request.headers.get("CF-Connecting-IP")||"unknown",(request.headers.get("User-Agent")||"").slice(0,512)).run();
 return Response.json({success:true,message:"Password updated. Please sign in again."},{headers:{"Cache-Control":"no-store"}});
}
