import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "../lib/auth.server";
import {offOnDate,type WeeklyRoster} from "../lib/hrm-weekly-off";

const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
const isAdmin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const canManage=(s:StaffSession)=>isAdmin(s)||hasPermission(s,"hrm.leave.manage");
const canSelf=(s:StaffSession)=>isAdmin(s)||hasPermission(s,"hrm.leave.self")||canManage(s);
const leaveTypes=["annual","casual","sick","unpaid","comp_off","other"] as const;
type LeaveType=(typeof leaveTypes)[number];
const dateOkay=(v:unknown):v is string=>typeof v==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const requestId=(v:unknown)=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
const localYear=()=>Number(new Date(Date.now()+6*3600000).toISOString().slice(0,4));
const leaveYear=(input:unknown)=>{const year=Number(input??localYear());return Number.isSafeInteger(year)&&year>=2020&&year<=2100?year:null;};
const audit=(db:D1Database,staffId:number,action:string,id:string,before:unknown,after:unknown)=>
 db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?, 'hrm','leave_request',?,?,?)").bind(staffId,action,id,before?JSON.stringify(before):null,JSON.stringify(after));

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!canSelf(s))return json({success:false,error:"Leave permission required"},403);
 const url=new URL(request.url),year=leaveYear(url.searchParams.get("year"));if(year===null)return json({success:false,error:"Invalid year"},400);
 const manage=canManage(s),viewAll=manage&&url.searchParams.get("scope")==="team";
 const scopeSql="EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=l.staff_id AND viewer.staff_id=?)";
 const data=await Promise.all([
  (viewAll
   ?env.DB.prepare("SELECT l.id,l.staff_id,s.name AS staff_name,l.leave_type,l.start_date,l.end_date,l.days,l.reason,l.status,l.created_at,l.approved_at FROM leave_requests l JOIN staff s ON s.id=l.staff_id WHERE l.start_date>=? AND l.start_date<? AND (?=1 OR "+scopeSql+") ORDER BY CASE l.status WHEN 'pending' THEN 0 ELSE 1 END,l.created_at DESC,l.id DESC LIMIT 300").bind(year+"-01-01",(year+1)+"-01-01",isAdmin(s)?1:0,s.staffId)
   :env.DB.prepare("SELECT l.id,l.staff_id,s.name AS staff_name,l.leave_type,l.start_date,l.end_date,l.days,l.reason,l.status,l.created_at,l.approved_at FROM leave_requests l JOIN staff s ON s.id=l.staff_id WHERE l.staff_id=? AND l.start_date>=? AND l.start_date<? ORDER BY l.created_at DESC,l.id DESC LIMIT 300").bind(s.staffId,year+"-01-01",(year+1)+"-01-01")).all(),
  env.DB.prepare("SELECT leave_type,annual_days,is_paid FROM hrm_leave_policies ORDER BY CASE leave_type WHEN 'annual' THEN 1 WHEN 'casual' THEN 2 WHEN 'sick' THEN 3 WHEN 'unpaid' THEN 4 ELSE 5 END").all(),
  env.DB.prepare("SELECT leave_type,COALESCE(SUM(days),0) AS used FROM leave_requests WHERE staff_id=? AND status='approved' AND start_date>=? AND start_date<? GROUP BY leave_type").bind(s.staffId,year+"-01-01",(year+1)+"-01-01").all(),
  manage?env.DB.prepare("SELECT COUNT(*) AS total FROM leave_requests l WHERE l.status='pending' AND (?=1 OR "+scopeSql+")").bind(isAdmin(s)?1:0,s.staffId).first():Promise.resolve(null),
  env.DB.prepare("SELECT (SELECT COUNT(*) FROM hrm_comp_off_credits WHERE staff_id=? AND status='approved') AS earned,(SELECT COALESCE(SUM(days),0) FROM leave_requests WHERE staff_id=? AND leave_type='comp_off' AND status='approved') AS used,(SELECT COALESCE(SUM(days),0) FROM leave_requests WHERE staff_id=? AND leave_type='comp_off' AND status='pending') AS pending").bind(s.staffId,s.staffId,s.staffId).first()
 ]);
 return json({success:true,year,canManage:manage,scope:viewAll?"team":"self",ownStaffId:s.staffId,requests:data[0].results||[],policies:data[1].results||[],used:data[2].results||[],pendingCount:(data[3] as {total?:number}|null)?.total||0,compOff:data[4]||{earned:0,used:0,pending:0}});
}

export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!canSelf(s))return json({success:false,error:"Leave permission required"},403);
 let body:Record<string,unknown>;try{const v=await request.json();if(!v||Array.isArray(v)||typeof v!=="object")throw Error();body=v as Record<string,unknown>;}catch{return json({success:false,error:"Valid JSON object required"},400);}
 const op=body.operation;
 if(op==="create"){
  const type=body.leave_type as LeaveType,start=body.start_date,end=body.end_date,reason=typeof body.reason==="string"?body.reason.trim():"";
  if(!leaveTypes.includes(type)||!dateOkay(start)||!dateOkay(end)||start>end||start.slice(0,4)!==end.slice(0,4)||reason.length<5||reason.length>1000)return json({success:false,error:"Choose a leave type, dates in the same year and a reason of 5–1000 characters"},400);
  const days=(Date.parse(end)-Date.parse(start))/86400000+1;
  if(days<1||days>90)return json({success:false,error:"A leave request can cover 1–90 calendar days"},400);
  if(type==="comp_off"){
   if(days!==1)return json({success:false,error:"Compensatory off must be requested one working day at a time"},400);
   const roster=await env.DB.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id=? AND effective_from<=? ORDER BY effective_from DESC").bind(s.staffId,start).all<WeeklyRoster>();
   if(!(roster.results||[]).length)return json({success:false,error:"An active weekly-off roster must be configured before comp leave can be used"},409);
   if(offOnDate(start,roster.results||[]))return json({success:false,error:"Compensatory leave must be taken on a normal working day, not another weekly off"},409);
   const earned=await env.DB.prepare("SELECT COUNT(*) AS days FROM hrm_comp_off_credits WHERE staff_id=? AND status='approved'").bind(s.staffId).first<{days:number}>();
   const reserved=await env.DB.prepare("SELECT COALESCE(SUM(days),0) AS days FROM leave_requests WHERE staff_id=? AND leave_type='comp_off' AND status IN ('pending','approved')").bind(s.staffId).first<{days:number}>();
   if(Number(earned?.days||0)-Number(reserved?.days||0)<1)return json({success:false,error:"No unused approved compensatory-off credit available"},409);
  }
  const overlapping=await env.DB.prepare("SELECT id FROM leave_requests WHERE staff_id=? AND status IN ('pending','approved') AND start_date<=? AND end_date>=? LIMIT 1").bind(s.staffId,end,start).first();
  if(overlapping)return json({success:false,error:"An existing pending/approved leave overlaps those dates"},409);
  const result=await env.DB.prepare("INSERT INTO leave_requests(staff_id,leave_type,start_date,end_date,days,reason,status) SELECT ?,?,?,?,?,?,'pending' WHERE NOT EXISTS(SELECT 1 FROM leave_requests WHERE staff_id=? AND status IN ('pending','approved') AND start_date<=? AND end_date>=?) AND (?=0 OR ((SELECT COUNT(*) FROM hrm_comp_off_credits WHERE staff_id=? AND status='approved')-(SELECT COALESCE(SUM(days),0) FROM leave_requests WHERE staff_id=? AND leave_type='comp_off' AND status IN ('pending','approved')))>=?)").bind(s.staffId,type,start,end,days,reason,s.staffId,end,start,type==="comp_off"?1:0,s.staffId,s.staffId,days).run();
  if(Number(result.meta?.changes||0)!==1)return json({success:false,error:"Another request overlaps those dates. Refresh"},409);
  const row=await env.DB.prepare("SELECT id FROM leave_requests WHERE staff_id=? ORDER BY id DESC LIMIT 1").bind(s.staffId).first<{id:number}>();
  if(row)await audit(env.DB,s.staffId,"hrm.leave.create",String(row.id),null,{leave_type:type,start_date:start,end_date:end,days,status:"pending"}).run();
  return json({success:true,message:"Leave request submitted for approval",id:row?.id},201);
 }
 if(op==="cancel"){
  const id=requestId(body.id);if(!id)return json({success:false,error:"Invalid request ID"},400);
  const row=await env.DB.prepare("SELECT id,staff_id,status FROM leave_requests WHERE id=?").bind(id).first<{id:number;staff_id:number;status:string}>();
  if(!row||row.staff_id!==s.staffId)return json({success:false,error:"Leave request not found"},404);
  if(row.status!=="pending")return json({success:false,error:"Only pending requests may be cancelled"},409);
  const done=await env.DB.prepare("UPDATE leave_requests SET status='cancelled' WHERE id=? AND staff_id=? AND status='pending'").bind(id,s.staffId).run();
  if(!done.meta.changes)return json({success:false,error:"Request was already processed"},409);
  await audit(env.DB,s.staffId,"hrm.leave.cancel",String(id),{status:"pending"},{status:"cancelled"}).run();
  return json({success:true,message:"Leave request cancelled"});
 }
 if(!canManage(s))return json({success:false,error:"Leave management permission required"},403);
 if(op==="decide"){
  const id=requestId(body.id),decision=body.decision;
  if(!id||!["approved","rejected"].includes(String(decision)))return json({success:false,error:"Valid request ID and decision required"},400);
  const row=await env.DB.prepare("SELECT id,staff_id,leave_type,start_date,end_date,days,status FROM leave_requests WHERE id=?").bind(id).first<{id:number;staff_id:number;leave_type:string;start_date:string;end_date:string;days:number;status:string}>();
  if(!row)return json({success:false,error:"Leave request not found"},404);
  if(row.status!=="pending")return json({success:false,error:"Only pending requests can be decided"},409);
  if(row.staff_id===s.staffId)return json({success:false,error:"You cannot approve or reject your own leave request"},403);
  if(!isAdmin(s)){
   const inScope=await env.DB.prepare("SELECT 1 AS ok FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=? AND viewer.staff_id=? LIMIT 1").bind(row.staff_id,s.staffId).first();
   if(!inScope)return json({success:false,error:"Employee is outside your authorized Branch/POP scope"},403);
  }
  if(decision==="approved"&&row.leave_type==="comp_off"){
   const earned=await env.DB.prepare("SELECT COUNT(*) AS days FROM hrm_comp_off_credits WHERE staff_id=? AND status='approved'").bind(row.staff_id).first<{days:number}>();
   const consumed=await env.DB.prepare("SELECT COALESCE(SUM(days),0) AS days FROM leave_requests WHERE staff_id=? AND leave_type='comp_off' AND status='approved'").bind(row.staff_id).first<{days:number}>();
   if(Number(earned?.days||0)-Number(consumed?.days||0)<Number(row.days))return json({success:false,error:"Not enough earned compensatory-off credit"},409);
  }
  if(decision==="approved"&&row.leave_type!=="unpaid"&&row.leave_type!=="comp_off"){
   const policy=await env.DB.prepare("SELECT annual_days FROM hrm_leave_policies WHERE leave_type=?").bind(row.leave_type).first<{annual_days:number|null}>();
   if(!policy||policy.annual_days===null)return json({success:false,error:"Configure annual leave allowance before approving paid leave"},409);
   if(policy.annual_days!=null){
    const used=await env.DB.prepare("SELECT COALESCE(SUM(days),0) AS used FROM leave_requests WHERE staff_id=? AND status='approved' AND leave_type=? AND start_date>=? AND start_date<?").bind(row.staff_id,row.leave_type,row.start_date.slice(0,4)+"-01-01",(Number(row.start_date.slice(0,4))+1)+"-01-01").first<{used:number}>();
    if(Number(used?.used||0)+Number(row.days)>Number(policy.annual_days))return json({success:false,error:"Approval exceeds the configured annual leave allowance"},409);
   }
  }
  const done=await env.DB.prepare("UPDATE leave_requests SET status=?,approved_by=?,approved_at=datetime('now') WHERE id=? AND status='pending' AND staff_id<>? AND (?=0 OR ((SELECT COUNT(*) FROM hrm_comp_off_credits WHERE staff_id=? AND status='approved')-(SELECT COALESCE(SUM(days),0) FROM leave_requests WHERE staff_id=? AND leave_type='comp_off' AND status='approved'))>=?)").bind(decision,s.staffId,id,s.staffId,decision==="approved"&&row.leave_type==="comp_off"?1:0,row.staff_id,row.staff_id,Number(row.days)).run();
  if(!done.meta.changes)return json({success:false,error:"Leave request status changed, refresh"},409);
  await audit(env.DB,s.staffId,"hrm.leave."+decision,String(id),{status:"pending"},{status:decision,staff_id:row.staff_id}).run();
  return json({success:true,message:"Leave "+decision});
 }
 if(op==="policy"){
  const type=body.leave_type as LeaveType,raw=body.annual_days;
  if(!leaveTypes.includes(type)||type==="comp_off")return json({success:false,error:"Comp Off is earned from verified weekly-off work, not an annual leave policy"},400);
  const days=raw===null||raw===""?null:Number(raw);
  if(days!==null&&(!Number.isFinite(days)||days<0||days>366||Math.round(days*2)!==days*2))return json({success:false,error:"Entitlement must be blank or 0–366 days in half-day increments"},400);
  await env.DB.prepare("UPDATE hrm_leave_policies SET annual_days=?,updated_by=?,updated_at=datetime('now') WHERE leave_type=?").bind(days,s.staffId,type).run();
  await audit(env.DB,s.staffId,"hrm.leave.policy",type,null,{annual_days:days}).run();
  return json({success:true,message:"Annual leave allowance saved"});
 }
 return json({success:false,error:"Unknown operation"},400);
}
