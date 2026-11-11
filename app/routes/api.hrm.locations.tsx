import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "../lib/auth.server";

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const isAdmin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const canManage=(s:StaffSession)=>isAdmin(s)||hasPermission(s,"hrm.attendance.locations.manage");
const canView=(s:StaffSession)=>canManage(s)||hasPermission(s,"hrm.attendance.self");
const id=(value:unknown)=>Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;
const num=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)?value:NaN;
async function branchAllowed(db:D1Database,s:StaffSession,branchId:number|null){
 if(isAdmin(s))return true;
 if(branchId===null)return false;
 return !!await db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? LIMIT 1").bind(s.staffId,branchId).first();
}
async function locationForManagement(db:D1Database,s:StaffSession,locationId:number){
 const row=await db.prepare("SELECT id,name,branch_id,is_active FROM hrm_attendance_locations WHERE id=?").bind(locationId).first<{id:number;name:string;branch_id:number|null;is_active:number}>();
 if(!row||!await branchAllowed(db,s,row.branch_id))return null;
 return row;
}
async function staffEligible(db:D1Database,staffId:number,branchId:number|null){
 const staff=await db.prepare("SELECT id,is_active FROM staff WHERE id=?").bind(staffId).first<{id:number;is_active:number}>();
 if(!staff||staff.is_active!==1)return false;
 if(branchId===null)return true;
 return !!await db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? LIMIT 1").bind(staffId,branchId).first();
}
async function audit(db:D1Database,s:StaffSession,action:string,entityId:string,before:unknown,after:unknown){
 await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,'hrm','attendance_location',?,?,?)")
 .bind(s.staffId,action,entityId,before===null?null:JSON.stringify(before),JSON.stringify(after)).run();
}

export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!canView(s))return json({success:false,error:"Mobile attendance permission required"},403);
 const manage=canManage(s),url=new URL(request.url),viewAll=manage&&url.searchParams.get("manage")==="1";
 const locations=await env.DB.prepare(
  "SELECT l.id,l.name,l.latitude,l.longitude,l.radius_m,l.max_accuracy_meters,l.branch_id,l.is_active,l.updated_at,b.name AS branch_name, " +
  "(SELECT COUNT(*) FROM hrm_attendance_location_staff a WHERE a.location_id=l.id) AS assigned_count " +
  "FROM hrm_attendance_locations l LEFT JOIN branches b ON b.id=l.branch_id " +
  "WHERE (?=1 OR l.is_active=1) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes scope WHERE scope.staff_id=? AND scope.branch_id=l.branch_id) OR (?=1 AND l.branch_id IS NULL)) " +
  "AND (?=1 OR EXISTS(SELECT 1 FROM hrm_attendance_location_staff a WHERE a.location_id=l.id AND a.staff_id=?)) " +
  "ORDER BY l.is_active DESC,l.name,l.id LIMIT 300"
 ).bind(viewAll?1:0,isAdmin(s)?1:0,s.staffId,manage?0:1,manage?1:0,s.staffId).all();
 const branches=manage?await env.DB.prepare(
  "SELECT b.id,b.name FROM branches b WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes scope WHERE scope.staff_id=? AND scope.branch_id=b.id)) ORDER BY b.name LIMIT 300"
 ).bind(isAdmin(s)?1:0,s.staffId).all():{results:[]};
 const staff=manage?await env.DB.prepare(
  "SELECT s.id,s.name,s.department FROM staff s WHERE s.is_active=1 AND (?=1 OR EXISTS(" +
  "SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes manager ON manager.branch_id=member.branch_id " +
  "WHERE member.staff_id=s.id AND manager.staff_id=?)) ORDER BY s.name LIMIT 1000"
 ).bind(isAdmin(s)?1:0,s.staffId).all():{results:[]};
 const assignments=manage?await env.DB.prepare(
  "SELECT a.location_id,a.staff_id,s.name AS staff_name FROM hrm_attendance_location_staff a " +
  "JOIN hrm_attendance_locations l ON l.id=a.location_id JOIN staff s ON s.id=a.staff_id " +
  "WHERE (?=1 OR l.branch_id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=l.branch_id)) " +
  "ORDER BY l.id,s.name LIMIT 10000"
 ).bind(isAdmin(s)?1:0,s.staffId).all():{results:[]};
 return json({success:true,locations:locations.results||[],branches:branches.results||[],staff:staff.results||[],assignments:assignments.results||[],canManage:manage});
}

export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!canManage(s))return json({success:false,error:"HR location management permission required"},403);
 let body:Record<string,unknown>;try{const v=await request.json();if(!v||Array.isArray(v)||typeof v!=="object")throw Error();body=v as Record<string,unknown>;}catch{return json({success:false,error:"Valid JSON object required"},400);}
 const op=body.operation;
 if(op==="save"){
  const locationId=body.id==null?null:id(body.id),name=typeof body.name==="string"?body.name.trim():"";
  if(body.id!=null&&!locationId)return json({success:false,error:"Invalid location ID"},400);
  const lat=num(body.latitude),lon=num(body.longitude),radius=num(body.radius_m),maxAccuracy=num(body.max_accuracy_meters);
  const branch=body.branch_id===null||body.branch_id===""?null:id(body.branch_id);
  if(!name||name.length>120||!Number.isFinite(lat)||lat< -90||lat>90||!Number.isFinite(lon)||lon< -180||lon>180||
     !Number.isInteger(radius)||radius<50||radius>2000||!Number.isInteger(maxAccuracy)||maxAccuracy<10||maxAccuracy>200||
     (body.branch_id!==null&&body.branch_id!==""&&!branch))
   return json({success:false,error:"Name, valid GPS, radius 50–2000m, accuracy 10–200m and branch are required"},400);
  if(!await branchAllowed(env.DB,s,branch))return json({success:false,error:"Location is outside authorized branch scope"},403);
  if(branch&&!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return json({success:false,error:"Select an active branch"},400);
  if(locationId){
   const old=await locationForManagement(env.DB,s,locationId);
   if(!old)return json({success:false,error:"Location not found or forbidden"},404);
   await env.DB.prepare("UPDATE hrm_attendance_locations SET name=?,latitude=?,longitude=?,radius_m=?,max_accuracy_meters=?,branch_id=?,updated_by=?,updated_at=datetime('now') WHERE id=?")
   .bind(name,lat,lon,radius,maxAccuracy,branch,s.staffId,locationId).run();
   // Reassignment is required after a branch change; old staff grants must never migrate silently.
   if(old.branch_id!==branch)await env.DB.prepare("DELETE FROM hrm_attendance_location_staff WHERE location_id=?").bind(locationId).run();
   await audit(env.DB,s,"hrm.attendance.location.update",String(locationId),old,{name,latitude:lat,longitude:lon,radius_m:radius,max_accuracy_meters:maxAccuracy,branch_id:branch,assignments_cleared:old.branch_id!==branch});
  }else{
   const created=await env.DB.prepare("INSERT INTO hrm_attendance_locations(name,latitude,longitude,radius_m,max_accuracy_meters,branch_id,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?)")
   .bind(name,lat,lon,radius,maxAccuracy,branch,s.staffId,s.staffId).run();
   const newId=Number(created.meta.last_row_id||0);
   await audit(env.DB,s,"hrm.attendance.location.create",String(newId),null,{name,latitude:lat,longitude:lon,radius_m:radius,max_accuracy_meters:maxAccuracy,branch_id:branch});
  }
  return json({success:true,message:"Approved location saved. Assign staff to enable mobile punches."});
 }
 if(op==="set_active"){
  const locationId=id(body.id);
  if(!locationId||typeof body.enabled!=="boolean")return json({success:false,error:"Valid location and status required"},400);
  const old=await locationForManagement(env.DB,s,locationId);
  if(!old)return json({success:false,error:"Location not found or forbidden"},404);
  await env.DB.prepare("UPDATE hrm_attendance_locations SET is_active=?,updated_by=?,updated_at=datetime('now') WHERE id=?")
  .bind(body.enabled?1:0,s.staffId,locationId).run();
  await audit(env.DB,s,"hrm.attendance.location.status",String(locationId),{is_active:old.is_active},{is_active:body.enabled?1:0});
  return json({success:true,message:body.enabled?"Location enabled":"Location disabled"});
 }
 if(op==="assign"||op==="unassign"){
  const locationId=id(body.location_id),staffId=id(body.staff_id);
  if(!locationId||!staffId)return json({success:false,error:"Location and staff are required"},400);
  const location=await locationForManagement(env.DB,s,locationId);
  if(!location)return json({success:false,error:"Location not found or forbidden"},404);
  if(!isAdmin(s)&&!await branchAllowed(env.DB,s,location.branch_id))return json({success:false,error:"Not authorized for branch"},403);
  if(op==="assign"){
   if(!await staffEligible(env.DB,staffId,location.branch_id))return json({success:false,error:"Staff is inactive or not authorized for this branch"},403);
   await env.DB.prepare("INSERT OR IGNORE INTO hrm_attendance_location_staff(location_id,staff_id,assigned_by) VALUES(?,?,?)").bind(locationId,staffId,s.staffId).run();
  }else{
   await env.DB.prepare("DELETE FROM hrm_attendance_location_staff WHERE location_id=? AND staff_id=?").bind(locationId,staffId).run();
  }
  await audit(env.DB,s,"hrm.attendance.location."+op,String(locationId),null,{staff_id:staffId,operation:op});
  return json({success:true,message:op==="assign"?"Staff authorized for location":"Staff authorization revoked"});
 }
 return json({success:false,error:"Unknown operation"},400);
}
