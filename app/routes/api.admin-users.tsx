import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hashPassword, isSameOrigin, type AuthEnv } from "../lib/auth.server";

function json(data:unknown,status=200){return Response.json(data,{status,headers:{"Cache-Control":"no-store"}});}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session||(session.role!=="admin"&&session.role!=="super_admin"))return json({success:false,error:"Administrator permission required"},403);
  const {results}=await env.DB.prepare("SELECT id,name,email,phone,is_active,created_at FROM staff WHERE role IN ('admin','super_admin') ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END,name").all();
  return json({success:true,admins:results});
}
export async function action({context,request}:ActionFunctionArgs){
  if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
  if(!isSameOrigin(request))return json({success:false,error:"Invalid request origin"},403);
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session||(session.role!=="admin"&&session.role!=="super_admin"))return json({success:false,error:"Administrator permission required"},403);
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return json({success:false,error:"JSON request body required"},415);
  let body:unknown;try{body=await request.json();}catch{return json({success:false,error:"Malformed JSON"},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,error:"Invalid request body"},400);
  const input=body as Record<string,unknown>;
  const name=typeof input.name==="string"?input.name.trim().slice(0,150):"";
  const email=typeof input.email==="string"?input.email.trim().toLowerCase().slice(0,254):"";
  const phone=typeof input.phone==="string"?input.phone.trim().slice(0,30):null;
  const password=typeof input.password==="string"?input.password:"";
  if(!name||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<10||password.length>256)return json({success:false,error:"Enter a name, valid email and password of at least 10 characters."},400);
  const existing=await env.DB.prepare("SELECT id FROM staff WHERE lower(email)=lower(?)").bind(email).first();
  if(existing)return json({success:false,error:"An account with this email already exists."},409);
  try{
    const hashed=await hashPassword(password);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO staff(name,email,phone,role,is_active) VALUES(?,?,?,'admin',1)").bind(name,email,phone||null),
      env.DB.prepare("INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations) SELECT id,?,?,? FROM staff WHERE lower(email)=lower(?) AND role='admin' AND NOT EXISTS(SELECT 1 FROM staff_auth WHERE staff_id=staff.id)").bind(hashed.passwordHash,hashed.passwordSalt,hashed.iterations,email),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"admin.account.create","security","staff",email,JSON.stringify({email,role:"admin"}))
    ]);
    const created=await env.DB.prepare("SELECT s.id,s.name,s.email,s.phone,s.is_active,s.created_at FROM staff s JOIN staff_auth a ON a.staff_id=s.id WHERE lower(s.email)=lower(?) AND s.role='admin'").bind(email).first();
    if(!created)return json({success:false,error:"Admin account could not be verified. Check the staff authentication database."},500);
    return json({success:true,message:"Admin account created. The administrator can now sign in.",admin:created},201);
  }catch{
    return json({success:false,error:"Could not create administrator account. No changes should be assumed; check database constraints and retry safely."},500);
  }
}
