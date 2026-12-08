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
  const requestedCode=code.toUpperCase();
  const after=JSON.stringify({employee_code:requestedCode||null,branch_id:branch,pop_id:pop,active:false,login_created:false});
  try{
   // The server-generated email is UNIQUE, so every statement resolves this
   // attempt's staff ID even after profile/scope/audit inserts change row IDs.
   // D1 commits this complete batch together; no committed parent is deleted
   // to compensate for a later profile, scope or audit failure.
   const result=await env.DB.batch<{receipt?:string;created_staff_id?:number;created_staff_rows?:number}>([
    env.DB.prepare("INSERT INTO staff(name,email,phone,role,department,salary,is_active,hire_date) VALUES(?,?,?,'staff',?,NULL,0,NULL)")
     .bind(name,placeholder,mobile||null,department),
    env.DB.prepare("SELECT changes() AS created_staff_rows,last_insert_rowid() AS created_staff_id"),
    env.DB.prepare("INSERT INTO hrm_staff_profiles(staff_id,employee_code,office_phone,designation,position_name,remarks,updated_by) SELECT id,COALESCE(NULLIF(?,''),'STF-'||id),?,?,?,?,? FROM staff WHERE email=?")
     .bind(requestedCode,office||null,designation||null,position||null,remarks||null,s.staffId,placeholder),
    env.DB.prepare("INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) SELECT id,?,?,? FROM staff WHERE email=?")
     .bind(branch,pop,s.staffId,placeholder),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'hrm.staff.profile.create','hrm','staff',CAST(s.id AS TEXT),json_set(?,'$.employee_code',p.employee_code) FROM staff s JOIN hrm_staff_profiles p ON p.staff_id=s.id WHERE s.email=?")
     .bind(s.staffId,after,placeholder),
    // A silent trigger RAISE(IGNORE) must also roll back the batch. json('')
    // raises inside the transaction if the complete receipt is absent or
    // ambiguous; a JavaScript check after batch completion cannot roll it back.
    env.DB.prepare("SELECT json(CASE WHEN COUNT(*)=1 THEN json_object('staff_id',MIN(s.id),'employee_code',MIN(p.employee_code)) ELSE '' END) AS receipt FROM staff s JOIN hrm_staff_profiles p ON p.staff_id=s.id AND p.updated_by=? JOIN staff_branch_scopes sc ON sc.staff_id=s.id AND sc.branch_id=? AND sc.pop_id IS ? AND sc.assigned_by=? JOIN erp_audit_logs a ON a.actor_staff_id=? AND a.action='hrm.staff.profile.create' AND a.module='hrm' AND a.entity_type='staff' AND a.entity_id=CAST(s.id AS TEXT) AND a.after_json=json_set(?,'$.employee_code',p.employee_code) WHERE s.email=? AND s.role='staff' AND s.is_active=0 AND s.salary IS NULL AND s.hire_date IS NULL AND p.employee_code=COALESCE(NULLIF(?,''),'STF-'||s.id) COLLATE BINARY")
     .bind(s.staffId,branch,pop,s.staffId,s.staffId,after,placeholder,requestedCode)
   ]);
   // Trigger writes are included in provider metadata. The exact direct
   // INSERT receipt and complete in-transaction receipt establish creation.
   // SELECT preserves changes()/last_insert_rowid() for the remaining batch.
   if(!Array.isArray(result)||result.length!==6||!result.every(r=>r.success)||
      !Number.isSafeInteger(result[0].meta?.changes)||result[0].meta.changes<1||
      result[1].results?.length!==1||result[1].results[0].created_staff_rows!==1||
      result.slice(2,5).some(r=>Number(r.meta?.changes)!==1)||result[5].results?.length!==1||
      typeof result[5].results[0].receipt!=="string")throw Error("Staff creation not confirmed");
   const created=JSON.parse(result[5].results[0].receipt) as {staff_id?:unknown;employee_code?:unknown};
   const staffId=created.staff_id,employeeCode=created.employee_code;
   if(typeof staffId!=="number"||!Number.isSafeInteger(staffId)||staffId<=0||result[1].results[0].created_staff_id!==staffId||
      employeeCode!==(requestedCode||"STF-"+staffId))throw Error("Staff creation not confirmed");
   return json({success:true,staff_id:staffId,employee_code:employeeCode,message:"Employee created as inactive HR profile and assigned to Branch/POP. Account activation and roles require separate authorization."},201);
  }catch{
   // A lost response may follow a successful commit. Keep complete records and
   // their audit intact; do not turn an uncertain acknowledgement into DELETE.
   return json({success:false,error:"Employee creation could not be confirmed; check Staff Directory before retrying, and verify unique Employee ID and Branch/POP"},409);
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
