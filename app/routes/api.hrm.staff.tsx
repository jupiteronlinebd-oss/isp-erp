import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const permit=(s:StaffSession,p:string)=>admin(s)||hasPermission(s,p);
const staffInScope="EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?)";
const safeDate=(x:unknown)=>typeof x==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(x)&&!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!permit(s,"hrm.staff.view"))return json({success:false,error:"HR staff view permission required"},403);
 const wanted=Number(new URL(request.url).searchParams.get("staff_id"));
 const staffId=Number.isSafeInteger(wanted)&&wanted>0?wanted:null;
 const {results}=await env.DB.prepare("SELECT s.id,s.name,s.email,s.phone,s.role,s.department,s.salary,s.is_active,s.hire_date,hp.employee_code,hp.office_phone,hp.designation,hp.position_name,COALESCE((SELECT e.new_status FROM hrm_staff_lifecycle_events e WHERE e.staff_id=s.id ORDER BY e.id DESC LIMIT 1), CASE WHEN s.is_active=1 THEN 'active' ELSE 'inactive' END) AS employment_status,COALESCE((SELECT GROUP_CONCAT(DISTINCT b.name || CASE WHEN p.name IS NULL THEN ' / Branch-wide' ELSE ' / '||p.name END) FROM staff_branch_scopes sc JOIN branches b ON b.id=sc.branch_id LEFT JOIN pops p ON p.id=sc.pop_id WHERE sc.staff_id=s.id),'Unassigned') AS branches FROM staff s LEFT JOIN hrm_staff_profiles hp ON hp.staff_id=s.id WHERE (?=1 OR (s.role NOT IN ('admin','super_admin') AND "+staffInScope+")) "+(staffId?"AND s.id=? ":"")+"ORDER BY s.is_active DESC,s.name,s.id LIMIT 1000").bind(admin(s)?1:0,s.staffId,...(staffId?[staffId]:[])).all<any>();
 const canSalary=permit(s,"hrm.staff.salary.view");
 return json({success:true,staff:(results||[]).map(r=>({...r,salary:canSalary?Number(r.salary||0):null})),canManage:permit(s,"hrm.staff.manage"),canSalaryManage:permit(s,"hrm.staff.salary.manage"),canSalaryView:canSalary,canLifecycleView:permit(s,"hrm.staff.lifecycle.view"),canLifecycleManage:permit(s,"hrm.staff.lifecycle.manage"),canRejoin:permit(s,"hrm.staff.lifecycle.rehire"),canDocuments:admin(s)||hasPermission(s,"hrm.staff.documents.view")||hasPermission(s,"hrm.staff.documents.self.view"),canSecurityManage:admin(s),ownStaffId:s.staffId});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({success:false,error:"Invalid request"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!permit(s,"hrm.staff.manage"))return json({success:false,error:"HR profile management permission required"},403);
 let b:Record<string,unknown>;try{const data=await request.json();if(!data||typeof data!=="object"||Array.isArray(data))throw Error();b=data as Record<string,unknown>;}catch{return json({success:false,error:"JSON required"},400);}
 const id=Number(b.staff_id);
 if(!Number.isSafeInteger(id)||id<=0)return json({success:false,error:"Valid staff ID required"},400);
 const name=typeof b.name==="string"?b.name.trim():"",phone=typeof b.phone==="string"?b.phone.trim():"",department=typeof b.department==="string"?b.department.trim():"";
 const hire=typeof b.hire_date==="string"?b.hire_date.trim():"";
 if(!name||name.length>150||phone.length>30||!department||department.length>100||(hire&&!safeDate(hire)))return json({success:false,error:"Valid name, department, phone and hire date required"},400);
 const old=await env.DB.prepare("SELECT s.id,s.name,s.phone,s.department,s.hire_date,s.salary,s.role FROM staff s WHERE s.id=? AND (?=1 OR (s.role NOT IN ('admin','super_admin') AND "+staffInScope+"))").bind(id,admin(s)?1:0,s.staffId).first<any>();
 if(!old)return json({success:false,error:"Staff member not found in permitted scope"},404);
 const salaryProvided=Object.prototype.hasOwnProperty.call(b,"salary");
 if(salaryProvided&&!permit(s,"hrm.staff.salary.manage"))return json({success:false,error:"Salary management permission required"},403);
 const salary=Number(b.salary);
 if(salaryProvided&&(!Number.isFinite(salary)||salary<0||salary>1e9||Math.abs(Math.round(salary*100)-salary*100)>1e-6))return json({success:false,error:"Salary must be a non-negative BDT amount with up to 2 decimals"},400);
 if(salaryProvided&&id===s.staffId&&salary!==Number(old.salary||0))return json({success:false,error:"Staff cannot change their own salary"},403);
 if(!admin(s)&&["admin","super_admin"].includes(String(old.role)))return json({success:false,error:"Administrator HR profile is restricted"},403);
 if(salaryProvided){
  await env.DB.prepare("UPDATE staff SET name=?,phone=?,department=?,hire_date=?,salary=? WHERE id=?").bind(name,phone||null,department,hire||null,salary,id).run();
 }else{
  await env.DB.prepare("UPDATE staff SET name=?,phone=?,department=?,hire_date=? WHERE id=?").bind(name,phone||null,department,hire||null,id).run();
 }
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.staff.profile.update','hrm','staff',?,?,?)").bind(s.staffId,String(id),JSON.stringify({name:old.name,phone:old.phone,department:old.department,hire_date:old.hire_date,salary:old.salary}),JSON.stringify({name,phone,department,hire_date:hire||null,salary:salaryProvided?salary:Number(old.salary||0)})).run();
 return json({success:true,message:"HR staff profile updated; login role and account access unchanged"});
}
