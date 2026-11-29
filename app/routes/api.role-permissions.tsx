import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";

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
    "WHERE r.role_key<>'super_admin' ORDER BY r.role_name,p.module,p.action"
  ).all();
  return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await requireAdmin(env,request);
  if(!session) return Response.json({success:false,error:"Administrator permission required"},{status:403});
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request origin"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const roleKey=typeof input.role_key==="string"?input.role_key.trim():"";
  if(!roleKey||roleKey.length>128) return Response.json({success:false,error:"Valid role_key is required"},{status:400});
  if(roleKey==="super_admin"||roleKey==="admin") return Response.json({success:false,error:"Built-in administrator permissions are protected"},{status:403});
  // Accept the original single-permission payload unchanged, or an atomic group
  // of explicit decisions. Neither format lets the client supply database IDs.
  const raw=Object.hasOwn(input,"changes")?input.changes:[input];
  if(!Array.isArray(raw)||!raw.length||raw.length>200) return Response.json({success:false,error:"Provide 1–200 permission changes"},{status:400});
  const changes:{permission_key:string;allowed:boolean}[]=[];
  const keys=new Set<string>();
  for(const item of raw){
    const key=typeof item?.permission_key==="string"?item.permission_key.trim():"";
    if(!key||key.length>128||typeof item?.allowed!=="boolean"||keys.has(key)) return Response.json({success:false,error:"Every permission needs a unique key and boolean allowed value"},{status:400});
    keys.add(key);
    changes.push({permission_key:key,allowed:item.allowed});
  }
  const role=await env.DB.prepare("SELECT id FROM roles WHERE role_key=?").bind(roleKey).first<{id:number}>();
  if(!role) return Response.json({success:false,error:"Role or permission not found"},{status:404});
  const payload=JSON.stringify(changes);
  const listing=await env.DB.prepare(
    "SELECT p.permission_key FROM json_each(?) input JOIN permissions p ON p.permission_key=json_extract(input.value,'$.permission_key')"
  ).bind(payload).all<{permission_key:string}>();
  if(listing.results.length!==changes.length) return Response.json({success:false,error:"Role or permission not found"},{status:404});
  try{
    await env.DB.batch([
      env.DB.prepare("INSERT INTO role_permissions(role_id,permission_id,allowed) "+
        "SELECT ?,p.id,json_extract(input.value,'$.allowed') FROM json_each(?) input "+
        "JOIN permissions p ON p.permission_key=json_extract(input.value,'$.permission_key') WHERE 1 "+
        "ON CONFLICT(role_id,permission_id) DO UPDATE SET allowed=excluded.allowed").bind(role.id,payload),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,changes.length===1?"role.permission.update":"role.permissions.update","security","role",roleKey,
          changes.length===1?JSON.stringify(changes[0]):payload)
    ]);
    return Response.json({success:true,message:changes.length===1?"Role permission updated":"Role permissions updated"});
  }catch{return Response.json({success:false,error:"Permission could not be updated"},{status:500});}
}
