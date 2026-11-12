import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:{"Cache-Control":"private, no-store"}});
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 const admin=s.role==="admin"||s.role==="super_admin";
 if(!admin&&!hasPermission(s,"hrm.staff.activity.view"))
  return reply({success:false,error:"Staff activity permission required"},403);
 const raw=Number(new URL(request.url).searchParams.get("staff_id"));
 if(!Number.isSafeInteger(raw)||raw<=0)return reply({success:false,error:"Valid employee ID required"},400);
 const target=await env.DB.prepare("SELECT id,name,role FROM staff WHERE id=?").bind(raw).first<{id:number;name:string;role:string}>();
 if(!target)return reply({success:false,error:"Staff member not found"},404);
 if(!admin){
  if(["admin","super_admin"].includes(target.role))return reply({success:false,error:"Administrator activity is restricted"},403);
  const scope=await env.DB.prepare("SELECT 1 AS allowed FROM staff_branch_scopes viewer JOIN staff_branch_scopes member ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE viewer.staff_id=? AND member.staff_id=? LIMIT 1").bind(s.staffId,raw).first();
  if(!scope)return reply({success:false,error:"Staff outside authorized Branch/POP"},403);
 }
 const [login,audit]=await Promise.all([
  env.DB.prepare("SELECT id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,created_at FROM staff_login_activity WHERE staff_id=? ORDER BY id DESC LIMIT 100").bind(raw).all<{
   id:number;event_type:string;ip_address:string|null;user_agent:string|null;latitude:number|null;longitude:number|null;location_accuracy:number|null;created_at:string
  }>(),
  env.DB.prepare("SELECT a.id,a.action,a.module,a.entity_type,a.entity_id,a.created_at,actor.name AS actor_name FROM erp_audit_logs a LEFT JOIN staff actor ON actor.id=a.actor_staff_id WHERE a.actor_staff_id=? OR (a.entity_type='staff' AND a.entity_id=?) OR (a.entity_type='staff_document' AND EXISTS(SELECT 1 FROM hrm_staff_documents doc WHERE doc.id=CAST(a.entity_id AS INTEGER) AND doc.staff_id=?)) ORDER BY a.id DESC LIMIT 150")
   .bind(raw,String(raw),raw).all<{id:number;action:string;module:string;entity_type:string;entity_id:string;created_at:string;actor_name:string|null}>()
 ]);
 return reply({success:true,staff:{id:target.id,name:target.name},login_events:login.results||[],activity:audit.results||[],
  note:"Employee login activity and ERP audit trail. Past failed login attempts without a verified staff ID cannot be safely attributed to an employee. Passwords, tokens, full document contents and raw audit payloads are never returned."});
}
