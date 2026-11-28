import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || (session.role!=="admin" && session.role!=="super_admin")) {
    return Response.json({success:false,error:"Administrator permission required"},{status:403});
  }
  const {results:roles}=await env.DB.prepare(
    "SELECT id,role_key,role_name,description FROM roles WHERE role_key NOT IN ('admin','super_admin') ORDER BY role_name"
  ).all();
  const {results:staff}=await env.DB.prepare(
    "SELECT s.id,s.name,s.email,s.role,s.is_active,r.role_key,r.role_name "+
    "FROM staff s LEFT JOIN staff_role_assignments a ON a.staff_id=s.id "+
    "LEFT JOIN roles r ON r.id=a.role_id ORDER BY s.name"
  ).all();
  return Response.json({success:true,roles,staff},{headers:{"Cache-Control":"no-store"}});
}

export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Same-origin request required"},{status:403});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || (session.role!=="admin" && session.role!=="super_admin")) {
    return Response.json({success:false,error:"Administrator permission required"},{status:403});
  }
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) {
    return Response.json({success:false,error:"JSON request body required"},{status:415});
  }
  let body:unknown;
  try { body=await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if(!body || typeof body!=="object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const staffId=Number(input.staff_id);
  const roleKey=typeof input.role_key==="string"?input.role_key.trim():"";
  if(!Number.isSafeInteger(staffId)||staffId<=0||!roleKey) return Response.json({success:false,error:"Valid staff_id and role_key are required"},{status:400});
  if(roleKey==="super_admin" || roleKey==="admin") return Response.json({success:false,error:"Built-in administrator roles cannot be assigned through staff role mapping"},{status:403});
  const target=await env.DB.prepare("SELECT id,role FROM staff WHERE id=? AND is_active=1").bind(staffId).first<{id:number;role:string}>();
  if(!target) return Response.json({success:false,error:"Active staff member not found"},{status:404});
  if(target.role==="admin" || target.role==="super_admin") return Response.json({success:false,error:"Built-in administrator access cannot be downgraded here"},{status:409});
  const role=await env.DB.prepare("SELECT id,role_key FROM roles WHERE role_key=?").bind(roleKey).first<{id:number;role_key:string}>();
  if(!role) return Response.json({success:false,error:"Unknown role"},{status:404});
  if(roleKey==="branch_admin"||roleKey==="pop_admin"){
    const scope=await env.DB.prepare("SELECT 1 AS ok FROM staff_branch_scopes s "+
      "JOIN branches b ON b.id=s.branch_id LEFT JOIN pops p ON p.id=s.pop_id AND p.branch_id=b.id "+
      "WHERE s.staff_id=? AND "+(roleKey==="branch_admin"?"s.pop_id IS NULL":"p.id IS NOT NULL")+" LIMIT 1").bind(staffId).first();
    const branchWide=roleKey==="pop_admin"&&await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND pop_id IS NULL LIMIT 1").bind(staffId).first();
    if(branchWide)return Response.json({success:false,error:"Remove whole-branch assignments before assigning POP Admin."},{status:409});
    if(!scope)return Response.json({success:false,error:roleKey==="branch_admin"
      ?"Assign a full Branch scope under Branches before setting Branch Admin."
      :"Assign an exact POP under Branches before setting POP Admin."},{status:409});
  }
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM staff_role_assignments WHERE staff_id=?").bind(staffId),
      env.DB.prepare("INSERT INTO staff_role_assignments(staff_id,role_id,assigned_by) VALUES(?,?,?)").bind(staffId,role.id,session.staffId),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,"staff.role.assign","security","staff",String(staffId),JSON.stringify({role_key:roleKey}))
    ]);
    return Response.json({success:true,message:"Staff role updated. The staff member should sign in again to refresh access."},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return Response.json({success:false,error:"Role assignment could not be saved"},{status:500});
  }
}
