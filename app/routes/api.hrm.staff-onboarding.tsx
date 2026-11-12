import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {hrCan,hrAdmin,staffWithinHrScope,canAssignHrScope,authorizedHrLocations} from "../lib/hrm-staff-scope.server";
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
const validId=(value:unknown)=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:null;};
const string=(v:unknown,max:number)=>typeof v==="string"&&v.trim().length<=max?v.trim():null;
const codeValid=(s:string)=>/^(?:E\d{4,6}|STF-[0-9]+|[A-Z][A-Z0-9_-]{2,24})$/.test(s);
const phoneValid=(s:string)=>!s||/^01[3-9][0-9]{8}$/.test(s);
const audit=(db:D1Database,actor:number,action:string,staff:number,after:unknown)=>db.prepare(
 "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'hrm','staff',?,?)")
 .bind(actor,action,String(staff),JSON.stringify(after)).run();
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!hrCan(s,"hrm.staff.view")&&!hrCan(s,"hrm.staff.create"))return json({success:false,error:"Staff Directory permission required"},403);
 const locations=await authorizedHrLocations(env.DB,s);
 return json({success:true,...locations,canCreate:hrCan(s,"hrm.staff.create"),canAssign:hrCan(s,"hrm.staff.assign"),
  canEdit:hrCan(s,"hrm.staff.manage"),isMainAdmin:hrAdmin(s)});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({success:false,error:"Invalid request method/origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 let b:Record<string,unknown>;
 try{const v=await request.json();if(!v||typeof v!=="object"||Array.isArray(v))throw Error();b=v as Record<string,unknown>;}
 catch{return json({success:false,error:"Valid JSON required"},400);}
 if(b.op==="create"){
  if(!hrCan(s,"hrm.staff.create"))return json({success:false,error:"Staff creation permission missing"},403);
  const name=string(b.name,150),department=string(b.department,100),mobile=string(b.phone,30),office=string(b.office_phone,30),
   designation=string(b.designation,100),position=string(b.position_name,150),remarks=string(b.remarks,1000),code=string(b.employee_code,32);
  const branch=validId(b.branch_id),pop=b.pop_id==null||b.pop_id===""?null:validId(b.pop_id);
  if(!name||!department||mobile===null||office===null||designation===null||position===null||remarks===null||code===null
   ||!phoneValid(mobile)||!phoneValid(office)||code&&!codeValid(code.toUpperCase())||!branch
   ||b.pop_id!=null&&b.pop_id!==""&&!pop)
   return json({success:false,error:"Enter a valid name, department, mobile, optional Employee ID and assigned Branch/POP"},400);
  if(!await canAssignHrScope(env.DB,s,branch,pop))return json({success:false,error:"Branch/POP outside permitted scope"},403);
  if(code&&await env.DB.prepare("SELECT 1 FROM hrm_staff_profiles WHERE employee_code=? COLLATE NOCASE LIMIT 1").bind(code).first())
   return json({success:false,error:"Duplicate Employee ID"},409);
  if(mobile&&await env.DB.prepare("SELECT 1 FROM staff WHERE phone=? AND lower(trim(name))=lower(?) LIMIT 1").bind(mobile,name).first())
   return json({success:false,error:"Employee name and mobile already match an existing staff record"},409);
  const uuid=crypto.randomUUID().replace(/-/g,"");
  const placeholder="new-"+uuid+"@staff-import.invalid";
  let staffId=0;
  try{
   const res=await env.DB.prepare("INSERT INTO staff(name,email,phone,role,department,salary,is_active,hire_date) VALUES(?,?,?,'staff',?,NULL,0,NULL)")
    .bind(name,placeholder,mobile||null,department).run();
   staffId=Number(res.meta.last_row_id);
   if(!Number.isSafeInteger(staffId)||staffId<=0)throw Error("Staff creation failed");
   const employeeCode=code?code.toUpperCase():"STF-"+staffId;
   await env.DB.batch([
    env.DB.prepare("INSERT INTO hrm_staff_profiles(staff_id,employee_code,office_phone,designation,position_name,remarks,updated_by) VALUES(?,?,?,?,?,?,?)")
     .bind(staffId,employeeCode,office||null,designation||null,position||null,remarks||null,s.staffId),
    env.DB.prepare("INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(?,?,?,?)").bind(staffId,branch,pop,s.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.staff.profile.create','hrm','staff',?,?)")
     .bind(s.staffId,String(staffId),JSON.stringify({employee_code:employeeCode,branch_id:branch,pop_id:pop,active:false,login_created:false}))
   ]);
   return json({success:true,staff_id:staffId,employee_code:employeeCode,message:"Employee created as inactive HR profile and assigned to Branch/POP. Account activation and roles require separate authorization."},201);
  }catch(e){
   // Delete only the newly-created inactive placeholder with no linked attendance/payroll; never delete existing users.
   if(staffId)await env.DB.prepare("DELETE FROM staff WHERE id=? AND email=? AND is_active=0 AND NOT EXISTS(SELECT 1 FROM employee_attendance WHERE staff_id=?) AND NOT EXISTS(SELECT 1 FROM payroll WHERE staff_id=?)")
    .bind(staffId,placeholder,staffId,staffId).run().catch(()=>{});
   return json({success:false,error:"Employee could not be created; verify unique Employee ID and Branch/POP"},409);
  }
 }
 if(b.op==="assign"){
  if(!hrCan(s,"hrm.staff.assign"))return json({success:false,error:"Staff assignment permission missing"},403);
  const id=validId(b.staff_id),branch=validId(b.branch_id),pop=b.pop_id==null||b.pop_id===""?null:validId(b.pop_id);
  if(!id||!branch||b.pop_id!=null&&b.pop_id!==""&&!pop)return json({success:false,error:"Valid Staff and Branch/POP required"},400);
  if(!await staffWithinHrScope(env.DB,s,id))return json({success:false,error:"Staff is outside authorized scope"},403);
  if(!await canAssignHrScope(env.DB,s,branch,pop))return json({success:false,error:"Target Branch/POP not permitted"},403);
  const old=await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND ((? IS NULL AND pop_id IS NULL) OR pop_id=?) LIMIT 1").bind(id,branch,pop,pop).first();
  if(old)return json({success:true,message:"Already assigned to this Branch/POP"});
  await env.DB.prepare("INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(?,?,?,?)").bind(id,branch,pop,s.staffId).run();
  await audit(env.DB,s.staffId,"hrm.staff.branch.assign",id,{branch_id:branch,pop_id:pop});
  return json({success:true,message:"Branch/POP assignment saved and visible in authorized Staff Directory"});
 }
 if(b.op==="profile"){
  if(!hrCan(s,"hrm.staff.manage"))return json({success:false,error:"Staff profile management permission missing"},403);
  const id=validId(b.staff_id),code=string(b.employee_code,32),office=string(b.office_phone,30),
   designation=string(b.designation,100),position=string(b.position_name,150),remark=string(b.remarks,1000);
  if(!id||code===null||office===null||designation===null||position===null||remark===null||!phoneValid(office)||code&&!codeValid(code.toUpperCase()))
   return json({success:false,error:"Valid staff details required"},400);
  if(!await staffWithinHrScope(env.DB,s,id))return json({success:false,error:"Staff not found in authorized scope"},403);
  const before=await env.DB.prepare("SELECT employee_code,office_phone,designation,position_name,remarks FROM hrm_staff_profiles WHERE staff_id=?").bind(id).first();
  try{
   await env.DB.prepare(`INSERT INTO hrm_staff_profiles(staff_id,employee_code,office_phone,designation,position_name,remarks,updated_by)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(staff_id) DO UPDATE SET employee_code=excluded.employee_code,office_phone=excluded.office_phone,
    designation=excluded.designation,position_name=excluded.position_name,remarks=excluded.remarks,updated_by=excluded.updated_by,updated_at=datetime('now')`)
   .bind(id,code?code.toUpperCase():null,office||null,designation||null,position||null,remark||null,s.staffId).run();
  }catch{return json({success:false,error:"Duplicate Employee ID or invalid profile"},409);}
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.staff.profile.extended_update','hrm','staff',?,?,?)")
   .bind(s.staffId,String(id),JSON.stringify(before||{}),JSON.stringify({employee_code:code,office_phone:office,designation,position_name:position,remarks:remark})).run();
  return json({success:true,message:"Extended employee profile updated; salary, login and attendance unchanged"});
 }
 return json({success:false,error:"Unknown employee management operation"},400);
}
