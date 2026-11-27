import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {configuredPayrollPolicy,missingPayrollSchema,parseStoredPayrollPolicy} from "../lib/hrm-configurable-payroll";
import {validHrmTimeZone} from "../lib/hrm-punch-state";
import {readHrmTimeZone} from "../lib/hrm-attendance-reconcile.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const defaultRule="WHERE is_default=1 AND is_active=1 ORDER BY id LIMIT 1";
type Rule={id:number;rule_name:string;monthly_working_days:number;standard_work_hours:number;overtime_multiplier:number;late_grace_minutes:number;absent_deduction_enabled:number;calculation_policy_json:string|null;updated_at:string};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s)&&!hasPermission(s,"hrm.payroll.view"))return json({success:false,error:"Payroll read permission required"},403);
 try{
  let migrated=true;
  const read=(column:string)=>env.DB.prepare("SELECT id,rule_name,monthly_working_days,standard_work_hours,overtime_multiplier,absent_deduction_enabled,late_grace_minutes,"+column+",updated_at FROM hrm_payroll_rules "+defaultRule).first<Rule>();
  const row=await read("calculation_policy_json").catch(error=>{if(!missingPayrollSchema(error,"calculation_policy_json"))throw error;migrated=false;return read("NULL AS calculation_policy_json");});
  const policy=parseStoredPayrollPolicy(row?.calculation_policy_json);
  return json({success:true,rule:row?{...row,calculation_policy_json:undefined,policy}:null,timeZone:await readHrmTimeZone(env.DB),canManage:migrated&&(admin(s)||hasPermission(s,"hrm.payroll.rules.manage"))});
 }catch{return json({success:false,error:"Payroll settings are unavailable or invalid. Existing payroll was not changed."},503);}
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s)&&!hasPermission(s,"hrm.payroll.rules.manage"))return json({success:false,error:"Payroll rule management permission required"},403);
 let b:Record<string,unknown>;try{const v=await request.json();if(typeof v!=="object"||!v||Array.isArray(v))throw Error();b=v as Record<string,unknown>;}catch{return json({success:false,error:"JSON object required"},400);}
 const {monthly_working_days:working,standard_work_hours:hours,overtime_multiplier:multiplier,late_grace_minutes:grace,absent_deduction_enabled:absent}=b;
 if(typeof working!=="number"||!Number.isInteger(working)||working<1||working>31||typeof hours!=="number"||!Number.isFinite(hours)||hours<=0||hours>24||typeof multiplier!=="number"||!Number.isFinite(multiplier)||multiplier<1||multiplier>5||typeof grace!=="number"||!Number.isInteger(grace)||grace<0||grace>240||typeof absent!=="boolean")return json({success:false,error:"Working days 1–31, hours above 0 to 24, multiplier 1–5, grace 0–240 minutes, and absent toggle are required"},400);
 const timeZone=b.timeZone;
 if(timeZone!==undefined&&(typeof timeZone!=="string"||!validHrmTimeZone(timeZone)))return json({success:false,error:"Enter a valid IANA timezone, for example Asia/Dhaka."},400);
 const policy=b.policy===undefined?undefined:configuredPayrollPolicy(b.policy);
 if(b.policy!==undefined&&!policy)return json({success:false,error:"Provide a valid shift with different start and end times, weekly holiday, late rule and holiday bonus."},400);
 try{
  const rule=await env.DB.prepare("SELECT id,monthly_working_days,standard_work_hours,overtime_multiplier,late_grace_minutes,absent_deduction_enabled,calculation_policy_json,updated_at FROM hrm_payroll_rules "+defaultRule).first<Rule>();
  if(!rule)return json({success:false,error:"No active default payroll rule configured"},409);
  const next={monthly_working_days:working,standard_work_hours:hours,overtime_multiplier:multiplier,late_grace_minutes:grace,
    absent_deduction_enabled:absent?1:0,calculation_policy_json:policy?JSON.stringify(policy):rule.calculation_policy_json};
  const previousZone=typeof timeZone==="string"?await readHrmTimeZone(env.DB):null;
  const [saved]=await env.DB.batch([
   env.DB.prepare("UPDATE hrm_payroll_rules SET monthly_working_days=?,standard_work_hours=?,overtime_multiplier=?,late_grace_minutes=?,absent_deduction_enabled=?,calculation_policy_json=?,updated_at=datetime('now') WHERE id=? AND is_default=1 AND is_active=1 AND monthly_working_days IS ? AND standard_work_hours IS ? AND overtime_multiplier IS ? AND late_grace_minutes IS ? AND absent_deduction_enabled IS ? AND calculation_policy_json IS ?").bind(working,hours,multiplier,grace,absent?1:0,next.calculation_policy_json,rule.id,rule.monthly_working_days,rule.standard_work_hours,rule.overtime_multiplier,rule.late_grace_minutes,rule.absent_deduction_enabled,rule.calculation_policy_json),
   ...(typeof timeZone==="string"?[env.DB.prepare("INSERT INTO settings(key,value) SELECT 'timezone',? WHERE changes()=1 ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(timeZone)]:[]),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'hrm.payroll.rules.update','hrm','payroll_rule',?,?,? WHERE changes()=1").bind(s.staffId,String(rule.id),JSON.stringify({...rule,timeZone:previousZone}),JSON.stringify({...next,timeZone:timeZone??previousZone}))
  ]);
  if(Number(saved.meta?.changes||0)!==1)return json({success:false,error:"Payroll rules changed. Refresh and review them again."},409);
  return json({success:true,message:"Payroll calculation settings saved. Approved and existing payroll drafts remain unchanged."});
 }catch{return json({success:false,error:"Could not save payroll settings. Existing payroll was not changed."},503);}
}
