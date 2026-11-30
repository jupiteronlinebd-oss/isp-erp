import {readGuard,saveGuard,canSetGuard} from "../lib/staff-network-guard.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import type {GeoMode} from "../lib/hrm-login-geofence";
const response=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const canView=(s:StaffSession)=>admin(s)||hasPermission(s,"security.geofence.view");
const canManage=(s:StaffSession)=>admin(s)||hasPermission(s,"security.geofence.manage");
const accessSql="(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes target JOIN staff_branch_scopes viewer ON target.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=target.pop_id) WHERE target.staff_id=s.id AND viewer.staff_id=?))";
const validDay=(v:string)=>v===""||(/^20\d{2}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v);
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 let s:StaffSession|null;
 try{s=await getStaffSession(env,request,false,{throwOnError:true});}
 catch{return response({success:false,error:"Session verification temporarily unavailable",retryable:true},503);}
 if(!s)return response({success:false,error:"Authentication required"},401);
 if(!canView(s))return response({success:false,error:"Geo-fence report permission required"},403);
 const u=new URL(request.url),from=u.searchParams.get("from")||"",to=u.searchParams.get("to")||"";
 if(!validDay(from)||!validDay(to)||(from&&to&&from>to))return response({success:false,error:"Invalid date range"},400);
 const [users,events,locations]=await Promise.all([
  env.DB.prepare("SELECT s.id,s.name,s.email,s.role,s.department,s.is_active,COALESCE(p.mode,'alert') AS mode FROM staff s LEFT JOIN staff_geo_login_policies p ON p.staff_id=s.id WHERE "+accessSql+" ORDER BY s.is_active DESC,s.name,s.id LIMIT 1000").bind(admin(s)?1:0,s.staffId).all(),
  env.DB.prepare(`SELECT e.id,e.staff_id,s.name AS staff_name,s.email AS staff_email,e.policy_mode,e.verdict,e.decision,
  e.latitude,e.longitude,e.accuracy_m,e.nearest_distance_m,e.nearest_location_id,l.name AS nearest_location,
  e.ip_address,e.created_at
  FROM staff_geo_login_events e JOIN staff s ON s.id=e.staff_id
  LEFT JOIN hrm_attendance_locations l ON l.id=e.nearest_location_id
  WHERE ${accessSql} AND (?='' OR substr(e.created_at,1,10)>=?) AND (?='' OR substr(e.created_at,1,10)<=?)
  ORDER BY e.id DESC LIMIT 300`).bind(admin(s)?1:0,s.staffId,from,from,to,to).all(),
  env.DB.prepare("SELECT id,name,branch_id,radius_m,is_active FROM hrm_attendance_locations WHERE is_active=1 ORDER BY name LIMIT 300").all()
 ]);
 // Do not expose unrelated branch site metadata to branch-scoped viewers.
 const safeLocations=admin(s)?locations.results||[]:(locations.results||[]).filter((l:any)=>(users.results||[]).length>0&&l.branch_id===null);
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,'security.geofence.report.view','security','geofence_report',?)").bind(s.staffId,String(from||"all")+":"+String(to||"all")).run();
 const guard=await canSetGuard(env,s)?await readGuard(env):null;
 return response({guard,success:true,staff:users.results||[],events:events.results||[],locations:safeLocations,canManage:canManage(s),limited:true});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return response({success:false,error:"Invalid request origin or method"},403);
 const env=context.cloudflare.env as AuthEnv;
 let s:StaffSession|null;
 try{s=await getStaffSession(env,request,false,{throwOnError:true});}
 catch{return response({success:false,error:"Session verification temporarily unavailable",retryable:true},503);}
 if(!s)return response({success:false,error:"Authentication required"},401);
 if(!canManage(s))return response({success:false,error:"Geo-fence management permission required"},403);
 let body:any;try{body=await request.json()}catch{return response({success:false,error:"Invalid JSON"},400);}
 if(body?.intent==="network_guard"){await saveGuard(env,s,body);return response({success:true});}
 const staffId=Number(body?.staff_id),mode=body?.mode as GeoMode;
 if(!Number.isSafeInteger(staffId)||staffId<=0||!["disabled","alert","block"].includes(mode))return response({success:false,error:"Valid staff ID and mode required"},400);
 const target=await env.DB.prepare("SELECT s.id,s.name,s.role FROM staff s WHERE s.id=? AND "+accessSql).bind(staffId,admin(s)?1:0,s.staffId).first<{id:number;name:string;role:string}>();
 if(!target)return response({success:false,error:"Employee not found in your branch scope"},404);
 if(mode==="block"&&(target.role==="admin"||target.role==="super_admin"))
  return response({success:false,error:"Admin accounts cannot be geo-blocked to avoid owner lockout"},400);
 const old=await env.DB.prepare("SELECT mode FROM staff_geo_login_policies WHERE staff_id=?").bind(staffId).first<{mode:string}>();
 await env.DB.prepare(`INSERT INTO staff_geo_login_policies(staff_id,mode,updated_by_staff_id)
 VALUES(?,?,?) ON CONFLICT(staff_id) DO UPDATE SET mode=excluded.mode,updated_by_staff_id=excluded.updated_by_staff_id,updated_at=datetime('now')`).bind(staffId,mode,s.staffId).run();
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'security.geofence.policy.update','security','staff',?,?,?)")
 .bind(s.staffId,String(staffId),JSON.stringify({mode:old?.mode||"alert"}),JSON.stringify({mode})).run();
 return response({success:true,staff_id:staffId,mode,message:"Login geo-fence policy saved"});
}
