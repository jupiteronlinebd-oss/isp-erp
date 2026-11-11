import type { ActionFunctionArgs } from "react-router";
import { createAdminSession,digestHex,isSameOrigin,sessionCookie,verifyPassword,type AuthEnv } from "../lib/auth.server";
import { clientSessionCookie,createClientSession,verifyClientCredentials } from "../lib/client-auth.server";
const LOGIN_WINDOW_SECONDS=900,MAX_EMAIL_IP_ATTEMPTS=8,MAX_IP_ATTEMPTS=40;
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as AuthEnv;let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request body"},{status:400});}
 const email=typeof body?.email==="string"?body.email.trim().toLowerCase().slice(0,254):"",password=typeof body?.password==="string"?body.password:"",rememberMe=body?.rememberMe===true;
 const lat=Number(body?.latitude),lon=Number(body?.longitude),accuracy=Number(body?.accuracy);
 if(!email||!password||password.length>256)return Response.json({success:false,error:"Login identifier and password are required"},{status:400});
 if(!Number.isFinite(lat)||lat < -90||lat>90||!Number.isFinite(lon)||lon < -180||lon>180||!Number.isFinite(accuracy)||accuracy<=0||accuracy>10000)return Response.json({success:false,error:"Location permission and a valid location fix are required to sign in."},{status:400,headers:{"Cache-Control":"no-store"}});
 const ip=request.headers.get("CF-Connecting-IP")||"unknown",ua=(request.headers.get("User-Agent")||"").slice(0,512);
 const [emailIpDigest,ipDigest]=await Promise.all([digestHex(ip+"|"+email),digestHex(ip)]);
 const throttleKey="auth:login-attempt:"+emailIpDigest,ipThrottleKey="auth:login-ip:"+ipDigest;
 const [a,b]=await Promise.all([env.CACHE.get(throttleKey),env.CACHE.get(ipThrottleKey)]);
 const attempts=Number(a||0),ipAttempts=Number(b||0);
 if(attempts>=MAX_EMAIL_IP_ATTEMPTS||ipAttempts>=MAX_IP_ATTEMPTS)return Response.json({success:false,error:"Too many login attempts. Try again in 15 minutes."},{status:429,headers:{"Retry-After":String(LOGIN_WINDOW_SECONDS),"Cache-Control":"no-store"}});
 const staff=await env.DB.prepare("SELECT s.id,s.name,s.email,s.role,a.password_hash,a.password_salt,a.iterations FROM staff s JOIN staff_auth a ON a.staff_id=s.id WHERE lower(s.email)=? AND s.is_active=1 LIMIT 1").bind(email).first<any>();
 const valid=!!staff&&await verifyPassword(password,staff.password_hash,staff.password_salt,staff.iterations);
 // A customer code may never silently resolve to a staff identity, even if both exist.
 const customerCodeMatch=await env.DB.prepare("SELECT c.id FROM customers c JOIN customer_portal_auth a ON a.customer_id=c.id WHERE upper(c.client_code)=upper(?) AND c.status='active' AND a.is_enabled=1 LIMIT 1").bind(email).first<{id:number}>();
 if(staff&&customerCodeMatch){
  // Collisions are denied, but still count toward both rate limits to prevent unlimited probing.
  await Promise.all([env.CACHE.put(throttleKey,String(attempts+1),{expirationTtl:LOGIN_WINDOW_SECONDS}),env.CACHE.put(ipThrottleKey,String(ipAttempts+1),{expirationTtl:LOGIN_WINDOW_SECONDS})]);
  return Response.json({success:false,error:"This login identifier cannot be used. Contact an administrator."},{status:409,headers:{"Cache-Control":"no-store"}});
 }
 if(!staff&&customerCodeMatch){
  const customerId=await verifyClientCredentials(env,email,password);
  if(customerId){
   await env.CACHE.delete(throttleKey);
   const token=await createClientSession(env,customerId);
   await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_id,actor_identifier) VALUES(NULL,'login',?,?,?,?,?,'customer',?,?)").bind(ip,ua,lat,lon,accuracy,String(customerId),email).run();
   return Response.json({success:true,redirectTo:"/client"},{headers:{"Set-Cookie":clientSessionCookie(token),"Cache-Control":"no-store"}});
  }
 }
 if(!valid||!staff){
  await Promise.all([env.CACHE.put(throttleKey,String(attempts+1),{expirationTtl:LOGIN_WINDOW_SECONDS}),env.CACHE.put(ipThrottleKey,String(ipAttempts+1),{expirationTtl:LOGIN_WINDOW_SECONDS})]);
  await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy) VALUES(NULL,'login_failed',?,?,?,?,?)").bind(ip,ua,lat,lon,accuracy).run();
  return Response.json({success:false,error:"Email or password is incorrect"},{status:401,headers:{"Cache-Control":"no-store"}});
 }
 await env.CACHE.delete(throttleKey);
 const token=await createAdminSession(env,Number(staff.id),rememberMe);
 await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy) VALUES(?,'login',?,?,?,?,?)").bind(Number(staff.id),ip,ua,lat,lon,accuracy).run();
 const isAdmin=staff.role==="admin"||staff.role==="super_admin";
 const popPermission=isAdmin?true:!!await env.DB.prepare("SELECT 1 FROM staff_role_assignments sra JOIN role_permissions rp ON rp.role_id=sra.role_id JOIN permissions p ON p.id=rp.permission_id WHERE sra.staff_id=? AND rp.allowed=1 AND p.permission_key IN ('branches.view','branches.manage') LIMIT 1").bind(staff.id).first();
 const popScope=isAdmin?true:!!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes sbs JOIN branches b ON b.id=sbs.branch_id WHERE sbs.staff_id=? AND b.status='active' LIMIT 1").bind(staff.id).first();
 const redirectTo=isAdmin?"/":popPermission&&popScope?"/pop/dashboard":"/access-pending";
 return Response.json({success:true,redirectTo,user:{name:staff.name,email:staff.email,role:staff.role}},{headers:{"Set-Cookie":sessionCookie(token,rememberMe),"Cache-Control":"no-store"}});
}
