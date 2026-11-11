import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const allowed=(s:StaffSession,p:string)=>admin(s)||hasPermission(s,p);
const date=(s:unknown):s is string=>typeof s==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const scope="(e.branch_id IS NULL OR ?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=e.branch_id))";
const canBranch=async(db:D1Database,s:StaffSession,id:number|null)=>{
 if(id===null)return admin(s);
 if(admin(s))return Boolean(await db.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(id).first());
 return Boolean(await db.prepare("SELECT 1 FROM staff_branch_scopes sc JOIN branches b ON sc.branch_id=b.id WHERE sc.staff_id=? AND sc.branch_id=? AND b.status='active' LIMIT 1").bind(s.staffId,id).first());
};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!allowed(s,"hrm.calendar.view"))return json({success:false,error:"HR Calendar view permission required"},403);
 const u=new URL(request.url),month=u.searchParams.get("month")||new Date(Date.now()+21600000).toISOString().slice(0,7);
 if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))return json({success:false,error:"Month must be YYYY-MM"},400);
 const [year,mon]=month.split("-").map(Number);
 const next=new Date(Date.UTC(year,mon,1)).toISOString().slice(0,10);
 const [events,branches]=await Promise.all([
  env.DB.prepare("SELECT e.id,e.title,e.event_type,e.start_date,e.end_date,e.branch_id,b.name AS branch_name,e.paid_holiday,e.description,e.is_active,e.created_at FROM hrm_calendar_events e LEFT JOIN branches b ON b.id=e.branch_id WHERE e.start_date<? AND e.end_date>=? AND "+scope+" ORDER BY e.start_date,e.id LIMIT 500").bind(next,month+"-01",admin(s)?1:0,s.staffId).all(),
  env.DB.prepare("SELECT b.id,b.name FROM branches b WHERE b.status='active' AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=b.id)) ORDER BY b.name").bind(admin(s)?1:0,s.staffId).all()
 ]);
 return json({success:true,month,events:events.results||[],branches:branches.results||[],canManage:allowed(s,"hrm.calendar.manage"),note:"Paid holiday is a planning flag only; payroll rules and recorded salary remain unchanged."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!allowed(s,"hrm.calendar.manage"))return json({success:false,error:"Calendar management permission required"},403);
 let b:Record<string,unknown>;try{const x=await request.json();if(!x||typeof x!=="object"||Array.isArray(x))throw Error();b=x as Record<string,unknown>;}catch{return json({success:false,error:"JSON object required"},400);}
 const id=Number(b.id),op=String(b.operation);
 if(op==="deactivate"||op==="activate"){
  if(!Number.isSafeInteger(id)||id<1)return json({success:false,error:"Invalid calendar record ID"},400);
  const item=await env.DB.prepare("SELECT id,branch_id,is_active FROM hrm_calendar_events WHERE id=?").bind(id).first<{id:number;branch_id:number|null;is_active:number}>();
  if(!item||!await canBranch(env.DB,s,item.branch_id))return json({success:false,error:"Calendar record outside permitted Branch scope"},404);
  const enabled=op==="activate"?1:0;
  await env.DB.batch([
   env.DB.prepare("UPDATE hrm_calendar_events SET is_active=?,updated_at=datetime('now') WHERE id=?").bind(enabled,id),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.calendar.toggle','hrm','calendar_event',?,?,?)").bind(s.staffId,String(id),JSON.stringify({is_active:item.is_active}),JSON.stringify({is_active:enabled}))
  ]);
  return json({success:true,message:enabled?"Calendar event activated":"Calendar event deactivated"});
 }
 if(op!=="create"&&op!=="update")return json({success:false,error:"Unknown operation"},400);
 const title=typeof b.title==="string"?b.title.trim():"",desc=typeof b.description==="string"?b.description.trim():"",
  type=String(b.event_type||"");
 if(!title||title.length<2||title.length>160||desc.length>2000||!["holiday","company_event","training","notice"].includes(type)||!date(b.start_date)||!date(b.end_date)||b.start_date>b.end_date)
  return json({success:false,error:"Provide title (2–160), event type, dates and description (max 2000)"},400);
 const days=(Date.parse(b.end_date)-Date.parse(b.start_date))/86400000+1;
 if(days>366)return json({success:false,error:"One calendar event may cover at most 366 days"},400);
 const raw=b.branch_id,branchId=raw===null||raw===""?null:Number(raw);
 if(branchId!==null&&(!Number.isSafeInteger(branchId)||branchId<=0))return json({success:false,error:"Invalid Branch ID"},400);
 if(!await canBranch(env.DB,s,branchId))return json({success:false,error:"Branch selection outside permitted scope"},403);
 if(type!=="holiday"&&b.paid_holiday===true)return json({success:false,error:"Only holiday records may be flagged paid"},400);
 const paid=type==="holiday"&&b.paid_holiday===true?1:0;
 if(op==="create"){
  const result=await env.DB.prepare("INSERT INTO hrm_calendar_events(title,event_type,start_date,end_date,branch_id,paid_holiday,description,created_by) VALUES(?,?,?,?,?,?,?,?)")
   .bind(title,type,b.start_date,b.end_date,branchId,paid,desc||null,s.staffId).run();
  const key=String(result.meta.last_row_id||"");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.calendar.create','hrm','calendar_event',?,?)")
   .bind(s.staffId,key,JSON.stringify({title,event_type:type,start_date:b.start_date,end_date:b.end_date,branch_id:branchId,paid_holiday:paid})).run();
  return json({success:true,message:"HR calendar entry created",id:result.meta.last_row_id},201);
 }
 if(!Number.isSafeInteger(id)||id<1)return json({success:false,error:"Invalid calendar entry ID"},400);
 const old=await env.DB.prepare("SELECT id,branch_id,title,event_type,start_date,end_date,paid_holiday FROM hrm_calendar_events WHERE id=?").bind(id).first<{id:number;branch_id:number|null}>();
 if(!old||!await canBranch(env.DB,s,old.branch_id))return json({success:false,error:"Event not found or outside your Branch scope"},404);
 await env.DB.batch([
  env.DB.prepare("UPDATE hrm_calendar_events SET title=?,event_type=?,start_date=?,end_date=?,branch_id=?,paid_holiday=?,description=?,updated_at=datetime('now') WHERE id=?")
   .bind(title,type,b.start_date,b.end_date,branchId,paid,desc||null,id),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.calendar.update','hrm','calendar_event',?,?,?)")
   .bind(s.staffId,String(id),JSON.stringify(old),JSON.stringify({title,event_type:type,start_date:b.start_date,end_date:b.end_date,branch_id:branchId,paid_holiday:paid}))
 ]);
 return json({success:true,message:"Calendar entry updated"});
}
