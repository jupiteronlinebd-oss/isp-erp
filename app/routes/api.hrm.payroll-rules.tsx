import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s)&&!hasPermission(s,"hrm.payroll.view"))return json({success:false,error:"Payroll read permission required"},403);
 const row=await env.DB.prepare("SELECT id,rule_name,monthly_working_days,standard_work_hours,overtime_multiplier,absent_deduction_enabled,late_grace_minutes,is_default,is_active,updated_at FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first();
 return json({success:true,rule:row,canManage:admin(s)||hasPermission(s,"hrm.payroll.rules.manage")});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s)&&!hasPermission(s,"hrm.payroll.rules.manage"))return json({success:false,error:"Payroll rule management permission required"},403);
 let b:Record<string,unknown>;try{const v=await request.json();if(typeof v!=="object"||!v||Array.isArray(v))throw Error();b=v as Record<string,unknown>;}catch{return json({success:false,error:"JSON object required"},400);}
 const working=Number(b.monthly_working_days),hours=Number(b.standard_work_hours),multiplier=Number(b.overtime_multiplier),grace=Number(b.late_grace_minutes),absent=b.absent_deduction_enabled;
 if(![working,hours,multiplier,grace].every(Number.isFinite)||working<1||working>31||hours<=0||hours>24||multiplier<1||multiplier>5||!Number.isInteger(grace)||grace<0||grace>240||typeof absent!=="boolean")return json({success:false,error:"Working days 1–31, hours 0–24, multiplier 1–5, grace 0–240 minutes, and absent toggle are required"},400);
 const rule=await env.DB.prepare("SELECT id,monthly_working_days,standard_work_hours,overtime_multiplier,late_grace_minutes,absent_deduction_enabled FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{id:number}>();
 if(!rule)return json({success:false,error:"No active default payroll rule configured"},409);
 await env.DB.batch([
  env.DB.prepare("UPDATE hrm_payroll_rules SET monthly_working_days=?,standard_work_hours=?,overtime_multiplier=?,late_grace_minutes=?,absent_deduction_enabled=?,updated_at=datetime('now') WHERE id=? AND is_default=1 AND is_active=1").bind(working,hours,multiplier,grace,absent?1:0,rule.id),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.payroll.rules.update','hrm','payroll_rule',?,?,?)").bind(s.staffId,String(rule.id),JSON.stringify(rule),JSON.stringify({monthly_working_days:working,standard_work_hours:hours,overtime_multiplier:multiplier,late_grace_minutes:grace,absent_deduction_enabled:absent?1:0}))
 ]);
 return json({success:true,message:"Payroll calculation settings saved. Approved and existing payroll drafts remain unchanged."});
}
