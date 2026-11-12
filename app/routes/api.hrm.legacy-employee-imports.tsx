import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {validatePrivateEmployeeCsv} from "../lib/hrm-legacy-employee-import";

const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
const can=(s:{role:string;permissions:string[]},key:string)=>
 s.role==="admin"||s.role==="super_admin"||hasPermission(s as any,key);
type StaffMatch={id:number;name:string;phone:string|null;email:string;is_active:number};
type Imported={id:number;employee_code:string;employee_name:string;mobile:string|null;office_phone:string|null;comment:string|null;department:string|null;designation:string|null;position_name:string|null;original_profile_url:string|null;linked_staff_id:number|null;review_status:string;imported_at:string;linked_name:string|null;linked_active:number|null};

export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 if(!["admin","super_admin"].includes(s.role)||!can(s,"hrm.staff.import.view"))return reply({success:false,error:"Main Admin legacy employee import permission required"},403);
 const result=await env.DB.prepare("SELECT i.id,i.employee_code,i.employee_name,i.mobile,i.office_phone,i.comment,i.department,i.designation,i.position_name,i.original_profile_url,i.linked_staff_id,i.review_status,i.imported_at,s.name AS linked_name,s.is_active AS linked_active FROM hrm_legacy_employee_imports i LEFT JOIN staff s ON s.id=i.linked_staff_id ORDER BY i.employee_code DESC LIMIT 1000").all<Imported>();
 const rows=result.results||[];
 return reply({success:true,rows,summary:{
  total:rows.length,created_inactive:rows.filter(r=>r.review_status==="imported_inactive").length,
  existing_linked:rows.filter(r=>r.review_status==="existing_linked").length,
  possible_match:rows.filter(r=>r.review_status==="possible_match").length,
  pending:rows.filter(r=>r.review_status==="pending").length
 },canManage:can(s,"hrm.staff.import.manage"),
 note:"Imported employee profiles are inactive with no credentials, salaries, attendance history or verified hire dates. Existing staff are not overwritten. HR must review identity and activate only with authorized onboarding."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return reply({success:false,error:"Invalid origin or method"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 if(!["admin","super_admin"].includes(s.role)||!can(s,"hrm.staff.import.manage"))return reply({success:false,error:"Main Admin legacy import management permission required"},403);
 if(!(request.headers.get("Content-Type")||"").toLowerCase().startsWith("multipart/form-data"))
  return reply({success:false,error:"Upload a private UTF-8 CSV file"},415);
 const length=Number(request.headers.get("Content-Length")||0);
 if(length>350000)return reply({success:false,error:"Import file cannot exceed 350 KB"},413);
 let form:FormData;
 try{form=await request.formData();}catch{return reply({success:false,error:"Invalid upload"},400);}
 const file=form.get("file");
 if(!(file instanceof File)||file.size>350000||!file.size)
  return reply({success:false,error:"Select a CSV file under 350 KB"},400);
 let records:ReturnType<typeof validatePrivateEmployeeCsv>;
 try{records=validatePrivateEmployeeCsv(await file.text());}
 catch(e){return reply({success:false,error:e instanceof Error?e.message:"Invalid employee file"},400);}
 let created=0,linked=0,review=0,already=0;
 const employeeCodes:string[]=[];
 try{
  for(const r of records){
   const inserted=await env.DB.prepare("INSERT OR IGNORE INTO hrm_legacy_employee_imports(employee_code,employee_name,mobile,office_phone,comment,department,designation,position_name,original_profile_url,review_status,imported_by) VALUES(?,?,?,?,?,?,?,?,?,'pending',?)")
    .bind(r.employee_code,r.name,r.mobile,r.office_phone||null,r.comment||null,r.department,r.designation||null,r.position_name||null,r.original_profile_url||null,s.staffId).run();
   if(Number(inserted.meta?.changes||0)===0){already++;continue;}
   employeeCodes.push(r.employee_code);
   const placeholder="legacy-"+r.employee_code.toLowerCase()+"@staff-import.invalid";
   const candidates=await env.DB.prepare("SELECT id,name,phone,email,is_active FROM staff WHERE lower(trim(name))=lower(?) OR phone=? OR email=? ORDER BY id LIMIT 20")
    .bind(r.name,r.mobile,placeholder).all<StaffMatch>();
   const matches=candidates.results||[];
   // Exact existing credentials/login remain unchanged. Never auto-match a merely similar name.
   const same=matches.filter(x=>x.email===placeholder||
    (String(x.name).trim().toLowerCase()===r.name.toLowerCase()&&String(x.phone||"")===r.mobile));
   if(matches.length===1&&same.length===1){
    await env.DB.prepare("UPDATE hrm_legacy_employee_imports SET linked_staff_id=?,review_status='existing_linked',last_reviewed_at=datetime('now') WHERE employee_code=?")
     .bind(same[0].id,r.employee_code).run();
    linked++;continue;
   }
   const alreadyHasCode=await env.DB.prepare("SELECT staff_id FROM hrm_staff_profiles WHERE lower(employee_code)=lower(?) LIMIT 1").bind(r.employee_code).first();
   if(matches.length||alreadyHasCode){
    await env.DB.prepare("UPDATE hrm_legacy_employee_imports SET review_status='possible_match' WHERE employee_code=?")
     .bind(r.employee_code).run();
    review++;continue;
   }
   // No login is created: placeholder domain, no password, inactive, no salary or hire date.
   const create=await env.DB.prepare("INSERT OR IGNORE INTO staff(name,email,phone,role,department,salary,is_active,hire_date) VALUES(?,?,?,'staff',?,NULL,0,NULL)")
    .bind(r.name,placeholder,r.mobile,r.department).run();
   const candidate=await env.DB.prepare("SELECT id FROM staff WHERE email=? AND is_active=0 LIMIT 1").bind(placeholder).first<{id:number}>();
   if(!candidate)throw Error("Unable to create an inactive profile for "+r.employee_code);
   await env.DB.batch([
    env.DB.prepare("INSERT INTO hrm_staff_profiles(staff_id,employee_code,office_phone,designation,position_name,remarks,updated_by) VALUES(?,?,?,?,?,?,?)")
     .bind(candidate.id,r.employee_code,r.office_phone||null,r.designation||null,r.position_name||null,r.comment||null,s.staffId),
    env.DB.prepare("UPDATE hrm_legacy_employee_imports SET linked_staff_id=?,review_status='imported_inactive' WHERE employee_code=?")
     .bind(candidate.id,r.employee_code)
   ]);
   created++;
  }
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.staff.legacy_csv_import','hrm','staff_import_batch',?,?)")
   .bind(s.staffId,records.length+"-record-batch",JSON.stringify({total:records.length,created_inactive:created,linked_existing:linked,possible_match:review,already_imported:already,employee_codes:employeeCodes})).run();
 }catch(e){
  return reply({success:false,error:"Import stopped; accepted rows are saved and will not duplicate if uploaded again. "+(e instanceof Error?e.message:"Database error"),counts:{created,linked,review,already}},500);
 }
 return reply({success:true,summary:{total:records.length,created_inactive:created,linked_existing:linked,possible_match:review,already_imported:already},
  message:"Private employee import completed. New HR profiles are inactive until authorized staff onboarding. Existing accounts and payroll were not changed."});
}
