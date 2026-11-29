import {getStaffSession,hasPermission,currentStaffPermissions,type AuthEnv,isSameOrigin} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {customerOtpHmacHex,getCustomerOtpSecret,normalizeBangladeshMobile,type CustomerOtpSecretEnv} from "./customer-onboarding-otp.server";
import {sendSms,isSmsModuleEnabled} from "./sms";
type FieldEnv=AuthEnv & CustomerOtpSecretEnv;
function fail(message:string,status=400):never{throw new Response(message,{status,headers:{"Cache-Control":"no-store"}})}
export async function fieldActor(env:FieldEnv,request:Request){
 const user=await getStaffSession(env,request,false,{throwOnError:true});if(!user)fail("Sign in required",401);
 const manage=hasPermission(user,"field.dispatch.manage")&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(user.staffId).first();
 const work=hasPermission(user,"field.dispatch.work");if(!work&&!manage)fail("Field permission required",403);
 return {user,manage,work,tenant:await installationTenant(env)};
}
export async function fieldBoard(env:FieldEnv,request:Request){
 const {user,manage,work,tenant}=await fieldActor(env,request);
 const tasks=await env.DB.prepare(`SELECT f.id,f.kind,f.assigned_to,s.name AS technician,c.name AS customer,c.client_code,t.ticket_number,f.created_at,f.completed_at
 FROM field_dispatch_tasks f JOIN customers c ON c.id=f.customer_id JOIN staff s ON s.id=f.assigned_to LEFT JOIN tickets t ON t.id=f.ticket_id WHERE f.tenant_id=? AND (?=1 OR f.assigned_to=?) ORDER BY (f.completed_at IS NULL) DESC,f.id DESC LIMIT 200`).bind(tenant,manage?1:0,user.staffId).all<{id:number;kind:string;assigned_to:number;technician:string;customer:string;client_code:string;ticket_number:string|null;created_at:string;completed_at:string|null}>();
 const staff=manage?(await env.DB.prepare("SELECT id,name FROM staff WHERE is_active=1 ORDER BY name").all<{id:number;name:string}>()).results:[];
 const positions=manage?(await env.DB.prepare("SELECT s.name,l.latitude,l.longitude,l.accuracy,l.observed_ms FROM field_dispatch_locations l JOIN staff s ON s.id=l.staff_id WHERE l.tenant_id=? AND l.observed_ms>=? AND EXISTS(SELECT 1 FROM field_dispatch_tasks f WHERE f.tenant_id=l.tenant_id AND f.assigned_to=l.staff_id AND f.completed_at IS NULL)").bind(tenant,Date.now()-120000).all<{name:string;latitude:number;longitude:number;accuracy:number;observed_ms:number}>()).results:[];
 return {tasks:tasks.results,staff,positions,manage,work,staffId:user.staffId,ref:crypto.randomUUID(),otpAvailable:!!getCustomerOtpSecret(env)&&await isSmsModuleEnabled(env.DB)};
}
export async function fieldChange(env:FieldEnv,request:Request,v:Record<string,unknown>){
 if(request.method!=="POST"||!isSameOrigin(request))fail("Same-origin POST required",403);
 const {user,manage,work,tenant}=await fieldActor(env,request),op=v.op,now=Date.now();
 if(op==="assign"){
  const tech=Number(v.staff),kind=v.kind,code=String(v.customer||"").trim(),ticket=kind==="support"?String(v.ticket||"").trim():null,ref=String(v.ref||"");
  if(!manage)fail("Dispatch permission required",403);
  if(!["connection","support"].includes(String(kind))||!Number.isSafeInteger(tech)||!code||code.length>100||!/^[-\da-f]{36}$/i.test(ref))fail("Invalid assignment");
  const target=await env.DB.prepare("SELECT role FROM staff WHERE id=? AND is_active=1").bind(tech).first<{role:string}>();
  if(!target)fail("Technician unavailable");
  const rights=await currentStaffPermissions(env.DB,tech,target.role);if(!rights.includes("*")&&!rights.includes("field.dispatch.work"))fail("Technician needs field work permission");
  const res=await env.DB.prepare(`INSERT OR IGNORE INTO field_dispatch_tasks(tenant_id,ref,kind,customer_id,ticket_id,assigned_to,created_by)
  SELECT ?,?,?,c.id,t.id,s.id,? FROM customers c JOIN staff s ON s.id=? AND s.is_active=1 LEFT JOIN tickets t ON t.customer_id=c.id AND t.ticket_number=? WHERE c.client_code=? AND (?='connection' OR (t.id IS NOT NULL AND t.status NOT IN ('closed','resolved')))`).bind(tenant,ref,kind,user.staffId,tech,ticket,code,kind).run();
  return {message:res.meta.changes?"Task assigned":"Check assignment, customer or open ticket"};
 }
 if(!work)fail("Technician permission required",403);
 if(op==="start"){
  const share=crypto.randomUUID();const r=await env.DB.prepare("INSERT INTO field_dispatch_sharing(tenant_id,staff_id,nonce,expires_ms) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM field_dispatch_tasks WHERE tenant_id=? AND assigned_to=? AND completed_at IS NULL) ON CONFLICT(tenant_id,staff_id) DO UPDATE SET nonce=excluded.nonce,expires_ms=excluded.expires_ms").bind(tenant,user.staffId,share,now+8*3600000,tenant,user.staffId).run();
  if(!r.meta.changes)fail("An active assigned task is required",409);return {message:"Foreground location sharing started",share};
 }
 if(op==="stop"){
  await env.DB.prepare("DELETE FROM field_dispatch_sharing WHERE tenant_id=? AND staff_id=?").bind(tenant,user.staffId).run();
  await env.DB.prepare("DELETE FROM field_dispatch_locations WHERE tenant_id=? AND staff_id=?").bind(tenant,user.staffId).run();return {message:"Location sharing stopped"};
 }
 if(op==="position"){
  const {latitude,longitude,accuracy,stamp}=v;
  if(typeof latitude!=="number"||!Number.isFinite(latitude)||Math.abs(latitude)>90||typeof longitude!=="number"||!Number.isFinite(longitude)||Math.abs(longitude)>180||typeof accuracy!=="number"||!Number.isFinite(accuracy)||accuracy<0||accuracy>500||typeof stamp!=="number"||!Number.isSafeInteger(stamp)||now-stamp>90000||stamp>now+5000)fail("A fresh accurate position is required");
  const r=await env.DB.prepare(`INSERT INTO field_dispatch_locations(tenant_id,staff_id,latitude,longitude,accuracy,observed_ms) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM field_dispatch_tasks WHERE tenant_id=? AND assigned_to=? AND completed_at IS NULL) AND EXISTS(SELECT 1 FROM field_dispatch_sharing WHERE tenant_id=? AND staff_id=? AND nonce=? AND expires_ms>=?)
 ON CONFLICT(tenant_id,staff_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude,accuracy=excluded.accuracy,observed_ms=excluded.observed_ms WHERE excluded.observed_ms>field_dispatch_locations.observed_ms`).bind(tenant,user.staffId,latitude,longitude,accuracy,stamp,tenant,user.staffId,tenant,user.staffId,String(v.share||""),now).run();
  return {message:r.meta.changes?"Location shared":"No new location recorded"};
 }
 if(op!=="send"&&op!=="complete")fail("Unknown action");
 const id=Number(v.task),secret=getCustomerOtpSecret(env);if(!secret||!await isSmsModuleEnabled(env.DB))fail("Customer OTP unavailable",503);
 const task=await env.DB.prepare("SELECT f.customer_id,f.otp_nonce,c.mobile_number,c.phone FROM field_dispatch_tasks f JOIN customers c ON c.id=f.customer_id WHERE f.tenant_id=? AND f.id=? AND f.assigned_to=? AND f.completed_at IS NULL").bind(tenant,id,user.staffId).first<{customer_id:number;otp_nonce:string|null;mobile_number:string|null;phone:string|null}>();
 if(!task)fail("Assigned task unavailable",404);
 const phone=normalizeBangladeshMobile(task.mobile_number||task.phone||"");if(!phone)fail("Customer mobile unavailable");
 const hash=(nonce:string,code:string)=>customerOtpHmacHex(secret,JSON.stringify(["field-task",tenant,id,task.customer_id,user.staffId,phone,nonce,code]));
 if(op==="send"){
  const nonce=crypto.randomUUID(),code=String((crypto.getRandomValues(new Uint32Array(1))[0]%900000)+100000);
  const reserve=await env.DB.prepare(`UPDATE field_dispatch_tasks SET otp_nonce=?,otp_hash=NULL,otp_until=NULL,otp_attempts=0,last_send=?,send_count=CASE WHEN send_day=date('now') THEN send_count+1 ELSE 1 END,send_day=date('now') WHERE id=? AND tenant_id=? AND assigned_to=? AND completed_at IS NULL AND last_send<=? AND (send_day IS NULL OR send_day<>date('now') OR send_count<5)`).bind(nonce,now,id,tenant,user.staffId,now-60000).run();
  if(!reserve.meta.changes)fail("Please wait before requesting another code",429);
  const sent=await sendSms(env.DB,phone,"Field visit "+id+" completion code: "+code+". Valid for 5 minutes. Share only after the work is complete.");
  if(!sent.success)fail("Code could not be delivered",503);
  await env.DB.prepare("UPDATE field_dispatch_tasks SET otp_hash=?,otp_until=? WHERE id=? AND tenant_id=? AND otp_nonce=? AND completed_at IS NULL").bind(await hash(nonce,code),now+300000,id,tenant,nonce).run();
  return {message:"Code sent to the registered customer"};
 }
 const value=String(v.code||"");if(!/^\d{6}$/.test(value)||!task.otp_nonce)fail("Invalid or expired code",409);
 const signature=await hash(task.otp_nonce,value);
 const [updated]=await env.DB.batch([
 env.DB.prepare(`UPDATE field_dispatch_tasks SET otp_attempts=otp_attempts+1,completed_at=CASE WHEN otp_hash=? THEN CURRENT_TIMESTAMP ELSE NULL END,otp_hash=CASE WHEN otp_hash=? OR otp_attempts>=4 THEN NULL ELSE otp_hash END WHERE id=? AND tenant_id=? AND assigned_to=? AND otp_nonce=? AND otp_hash IS NOT NULL AND otp_until>=? AND otp_attempts<5 AND completed_at IS NULL RETURNING completed_at`).bind(signature,signature,id,tenant,user.staffId,task.otp_nonce,now),
 env.DB.prepare("DELETE FROM field_dispatch_locations WHERE tenant_id=? AND staff_id=? AND NOT EXISTS(SELECT 1 FROM field_dispatch_tasks WHERE tenant_id=? AND assigned_to=? AND completed_at IS NULL)").bind(tenant,user.staffId,tenant,user.staffId)]);
 if(!(updated.results[0] as {completed_at?:string}|undefined)?.completed_at)fail("Invalid or expired code",409);
 return {message:"Visit completed with customer confirmation"};
}
