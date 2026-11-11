import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const manage=(s:StaffSession)=>admin(s)||hasPermission(s,"hrm.attendance.locations.manage");
const view=(s:StaffSession)=>manage(s)||hasPermission(s,"hrm.attendance.self");
const isId=(x:unknown)=>Number.isSafeInteger(Number(x))&&Number(x)>0?Number(x):null;
async function scopedBranch(env:AuthEnv,s:StaffSession,branchId:number|null){
 if(admin(s))return true;
 if(branchId===null)return false;
 const scope=await env.DB.prepare("SELECT 1 AS allowed FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? LIMIT 1").bind(s.staffId,branchId).first();
 return Boolean(scope);
}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!view(s))return json({success:false,error:"Mobile attendance permission required"},403);
 const canManage=manage(s),all=canManage&&new URL(request.url).searchParams.get("manage")==="1";
 const locations=await env.DB.prepare(`SELECT l.id,l.name,l.latitude,l.longitude,l.radius_m,l.branch_id,l.is_active,l.updated_at,b.name AS branch_name
 FROM hrm_attendance_locations l LEFT JOIN branches b ON b.id=l.branch_id
 WHERE (?=1 OR l.is_active=1)
 AND (?=1 OR l.branch_id IS NULL OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=l.branch_id))
 ORDER BY l.is_active DESC,l.name,l.id LIMIT 300`).bind(all?1:0,admin(s)?1:0,s.staffId).all();
 const branches=canManage
  ?await env.DB.prepare("SELECT b.id,b.name FROM branches b WHERE (?=1 OR EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=b.id)) ORDER BY b.name").bind(admin(s)?1:0,s.staffId).all()
  :{results:[]};
 return json({success:true,locations:locations.results||[],branches:branches.results||[],canManage,
  message:!locations.results.length?"No approved mobile-attendance site is configured for your scope. Ask HR to add an approved location.":undefined});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({success:false,error:"Invalid request"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!manage(s))return json({success:false,error:"Approved site management permission required"},403);
 let body:Record<string,unknown>;try{const b=await request.json();if(!b||typeof b!=="object"||Array.isArray(b))throw Error();body=b as Record<string,unknown>;}catch{return json({success:false,error:"Valid JSON object required"},400);}
 const op=body.operation;
 if(op==="save"){
  const id=body.id==null?null:isId(body.id),name=typeof body.name==="string"?body.name.trim():"";
  const lat=Number(body.latitude),lon=Number(body.longitude),radius=Number(body.radius_m),branch=body.branch_id==null||body.branch_id===""?null:isId(body.branch_id);
  if(!name||name.length>120||!Number.isFinite(lat)||lat< -90||lat>90||!Number.isFinite(lon)||lon< -180||lon>180||!Number.isInteger(radius)||radius<50||radius>5000||((body.branch_id!==null&&body.branch_id!=="")&&!branch))return json({success:false,error:"Name, valid GPS coordinates, radius 50–5000m and branch are required"},400);
  if(!await scopedBranch(env,s,branch))return json({success:false,error:"Location is outside your authorized branch scope"},403);
  if(branch){const exists=await env.DB.prepare("SELECT id FROM branches WHERE id=?").bind(branch).first();if(!exists)return json({success:false,error:"Unknown branch"},400);}
  if(id){
   const old=await env.DB.prepare("SELECT id,branch_id FROM hrm_attendance_locations WHERE id=?").bind(id).first<{id:number;branch_id:number|null}>();
   if(!old)return json({success:false,error:"Location not found"},404);
   if(!await scopedBranch(env,s,old.branch_id))return json({success:false,error:"No permission for this existing location"},403);
   const r=await env.DB.prepare("UPDATE hrm_attendance_locations SET name=?,latitude=?,longitude=?,radius_m=?,branch_id=?,updated_by=?,updated_at=datetime('now') WHERE id=?").bind(name,lat,lon,radius,branch,s.staffId,id).run();
   if(!r.meta.changes)return json({success:false,error:"Nothing changed"},409);
  }else{
   const r=await env.DB.prepare("INSERT INTO hrm_attendance_locations(name,latitude,longitude,radius_m,branch_id,created_by,updated_by) VALUES(?,?,?,?,?,?,?)").bind(name,lat,lon,radius,branch,s.staffId,s.staffId).run();
   if(!r.meta.changes)return json({success:false,error:"Location creation failed"},409);
  }
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.attendance.location.save','hrm','attendance_location',?,?)").bind(s.staffId,String(id||name),JSON.stringify({name,latitude:lat,longitude:lon,radius_m:radius,branch_id:branch})).run();
  return json({success:true,message:"Approved attendance location saved"});
 }
 if(op==="set_active"){
  const id=isId(body.id);if(!id||typeof body.enabled!=="boolean")return json({success:false,error:"Location ID and enabled status required"},400);
  const old=await env.DB.prepare("SELECT branch_id,is_active FROM hrm_attendance_locations WHERE id=?").bind(id).first<{branch_id:number|null;is_active:number}>();
  if(!old)return json({success:false,error:"Location not found"},404);
  if(!await scopedBranch(env,s,old.branch_id))return json({success:false,error:"Location outside your authorized branch scope"},403);
  await env.DB.prepare("UPDATE hrm_attendance_locations SET is_active=?,updated_by=?,updated_at=datetime('now') WHERE id=?").bind(body.enabled?1:0,s.staffId,id).run();
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.attendance.location.status','hrm','attendance_location',?,?,?)").bind(s.staffId,String(id),JSON.stringify({is_active:old.is_active}),JSON.stringify({is_active:body.enabled?1:0})).run();
  return json({success:true,message:body.enabled?"Location activated":"Location disabled"});
 }
 return json({success:false,error:"Unknown operation"},400);
}
