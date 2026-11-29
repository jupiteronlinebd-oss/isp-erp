import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

async function requireAdmin(env:AuthEnv,request:Request) {
  const session=await getStaffSession(env,request);
  if(!session || (session.role!=="admin" && session.role!=="super_admin")) return null;
  return session;
}
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  if(!await requireAdmin(env,request)) return Response.json({success:false,error:"Administrator permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT r.role_key,r.role_name,p.permission_key,p.module,p.action,COALESCE(rp.allowed,0) AS allowed "+
    "FROM roles r CROSS JOIN permissions p LEFT JOIN role_permissions rp ON rp.role_id=r.id AND rp.permission_id=p.id "+
    "WHERE r.role_key<>'super_admin' AND r.is_active=1 ORDER BY r.role_name,p.module,p.action"
  ).all();
  return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await requireAdmin(env,request);
  if(!session) return Response.json({success:false,error:"Administrator permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const roleKey=typeof input.role_key==="string"?input.role_key.trim():"";
  const permissionKey=typeof input.permission_key==="string"?input.permission_key.trim():"";
  if(typeof input.allowed!=="boolean"||!roleKey||!permissionKey) return Response.json({success:false,error:"role_key, permission_key and boolean allowed are required"},{status:400});
  if(roleKey==="super_admin"||roleKey==="admin") return Response.json({success:false,error:"Built-in administrator permissions are protected"},{status:403});
  const role=await env.DB.prepare("SELECT id FROM roles WHERE role_key=? AND is_active=1").bind(roleKey).first<{id:number}>();
  const permission=await env.DB.prepare("SELECT id FROM permissions WHERE permission_key=?").bind(permissionKey).first<{id:number}>();
  if(!role||!permission) return Response.json({success:false,error:"Role or permission not found"},{status:404});
  try{
    await env.DB.batch([
      env.DB.prepare("INSERT INTO role_permissions(role_id,permission_id,allowed) VALUES(?,?,?) ON CONFLICT(role_id,permission_id) DO UPDATE SET allowed=excluded.allowed").bind(role.id,permission.id,input.allowed?1:0),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"role.permission.update","security","role",roleKey,JSON.stringify({permission_key:permissionKey,allowed:input.allowed}))
    ]);
    return Response.json({success:true,message:"Role permission updated"});
  }catch{return Response.json({success:false,error:"Permission could not be updated"},{status:500});}
}
