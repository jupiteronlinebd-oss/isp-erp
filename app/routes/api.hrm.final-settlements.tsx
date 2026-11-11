import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const can=(s:StaffSession,p:string)=>admin(s)||hasPermission(s,p);
const id=(x:unknown)=>Number.isSafeInteger(Number(x))&&Number(x)>0?Number(x):null;
const goodDay=(s:unknown):s is string=>typeof s==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const staffScope="(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=e.staff_id AND viewer.staff_id=?))";
const settleScope="(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=x.staff_id AND viewer.staff_id=?))";
async function checkExit(db:D1Database,s:StaffSession,exitId:number){
 return db.prepare("SELECT e.id,e.staff_id,e.action,e.effective_date,st.name AS staff_name FROM hrm_staff_lifecycle_events e JOIN staff st ON st.id=e.staff_id WHERE e.id=? AND e.action IN ('resign','terminate') AND "+staffScope).bind(exitId,admin(s)?1:0,s.staffId)
  .first<{id:number;staff_id:number;action:string;effective_date:string;staff_name:string}>();
}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!can(s,"hrm.settlement.view"))return json({success:false,error:"Final settlement view permission required"},403);
 const [exits,settlements]=await Promise.all([
  env.DB.prepare(`SELECT e.id AS exit_event_id,e.staff_id,st.name AS staff_name,e.action,e.effective_date,e.reason,x.id AS settlement_id,x.status AS settlement_status
  FROM hrm_staff_lifecycle_events e JOIN staff st ON st.id=e.staff_id LEFT JOIN hrm_final_settlements x ON x.exit_event_id=e.id
  WHERE e.action IN ('resign','terminate') AND `+staffScope+` ORDER BY e.effective_date DESC,e.id DESC LIMIT 500`).bind(admin(s)?1:0,s.staffId).all(),
  env.DB.prepare(`SELECT x.id,x.exit_event_id,x.staff_id,st.name AS staff_name,e.effective_date,e.action AS exit_type,x.leave_encashment,x.severance_pay,x.other_additions,x.deductions,x.net_amount,x.notes,x.status,x.prepared_by,x.prepared_at,x.approved_by,x.approved_at,x.payment_method,x.payment_reference,x.payment_date,x.paid_by,x.paid_at
  FROM hrm_final_settlements x JOIN staff st ON st.id=x.staff_id JOIN hrm_staff_lifecycle_events e ON e.id=x.exit_event_id
  WHERE `+settleScope+` ORDER BY x.id DESC LIMIT 500`).bind(admin(s)?1:0,s.staffId).all()
 ]);
 return json({success:true,exits:exits.results||[],settlements:settlements.results||[],
  canPrepare:can(s,"hrm.settlement.prepare"),canApprove:can(s,"hrm.settlement.approve"),canRecord:can(s,"hrm.settlement.record"),
  note:"Final settlement includes HR termination adjustments only. Regular unpaid salary is processed through the approved Monthly Payroll / Payment Ledger to avoid double payment."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 let b:Record<string,unknown>;try{const value=await request.json();if(!value||typeof value!=="object"||Array.isArray(value))throw Error();b=value as Record<string,unknown>;}catch{return json({success:false,error:"Valid JSON required"},400);}
 const op=b.operation;
 if(op==="save"){
  if(!can(s,"hrm.settlement.prepare"))return json({success:false,error:"Final settlement preparation permission required"},403);
  const exitId=id(b.exit_event_id),settlementId=b.id===null||b.id===undefined?null:id(b.id);
  if(!exitId)return json({success:false,error:"Select an actual Resigned or Terminated employment event"},400);
  const exit=await checkExit(env.DB,s,exitId);
  if(!exit)return json({success:false,error:"Exit event not found or outside permitted Branch/POP"},404);
  if(exit.staff_id===s.staffId)return json({success:false,error:"Cannot prepare your own final settlement"},403);
  const amounts=[b.leave_encashment,b.severance_pay,b.other_additions,b.deductions].map(Number);
  if(amounts.some(x=>!Number.isFinite(x)||x<0||x>1e9||Math.abs(Math.round(x*100)-x*100)>1e-6))return json({success:false,error:"Settlement amounts must be non-negative BDT values with at most 2 decimals"},400);
  const [leave,severance,additions,deductions]=amounts,net=Number((leave+severance+additions-deductions).toFixed(2));
  const note=typeof b.notes==="string"?b.notes.trim():"";
  if(note.length<5||note.length>2000||net<0||net>1e9)return json({success:false,error:"A reason (5–2000 characters) and non-negative settlement total are required"},400);
  try{
   if(settlementId){
    const row=await env.DB.prepare("SELECT id,status,exit_event_id,prepared_by FROM hrm_final_settlements WHERE id=?").bind(settlementId).first<{status:string;exit_event_id:number;prepared_by:number}>();
    if(!row||row.exit_event_id!==exitId||row.status!=="draft")return json({success:false,error:"Only a Draft settlement for the same departure can be edited"},409);
    const updated=await env.DB.prepare("UPDATE hrm_final_settlements SET leave_encashment=?,severance_pay=?,other_additions=?,deductions=?,net_amount=?,notes=? WHERE id=? AND status='draft'").bind(leave,severance,additions,deductions,net,note,settlementId).run();
    if(!updated.meta.changes)return json({success:false,error:"Settlement status changed, refresh"},409);
   }else{
    const r=await env.DB.prepare("INSERT INTO hrm_final_settlements(exit_event_id,staff_id,leave_encashment,severance_pay,other_additions,deductions,net_amount,notes,prepared_by) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(exitId,exit.staff_id,leave,severance,additions,deductions,net,note,s.staffId).run();
    if(!r.meta.changes)return json({success:false,error:"Could not create settlement"},409);
   }
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.settlement.save','hrm','staff_exit',?,?)")
    .bind(s.staffId,String(exitId),JSON.stringify({exit_event_id:exitId,net_amount:net,notes:note,leave_encashment:leave,severance_pay:severance,other_additions:additions,deductions})).run();
   return json({success:true,message:"Final settlement draft saved. It is not approved or paid."});
  }catch{return json({success:false,error:"Cannot save settlement: a draft may already exist for this departure"},409);}
 }
 const settlementId=id(b.id);if(!settlementId)return json({success:false,error:"Settlement ID required"},400);
 const row=await env.DB.prepare("SELECT x.id,x.staff_id,x.status,x.prepared_by,x.approved_by,x.net_amount,x.exit_event_id FROM hrm_final_settlements x WHERE x.id=? AND "+settleScope)
  .bind(settlementId,admin(s)?1:0,s.staffId).first<{id:number;staff_id:number;status:string;prepared_by:number;approved_by:number|null;net_amount:number;exit_event_id:number}>();
 if(!row)return json({success:false,error:"Settlement outside permitted scope or not found"},404);
 if(row.staff_id===s.staffId)return json({success:false,error:"Cannot approve or pay your own final settlement"},403);
 if(op==="approve"){
  if(!can(s,"hrm.settlement.approve"))return json({success:false,error:"Settlement approval permission required"},403);
  if(row.status!=="draft"||row.prepared_by===s.staffId)return json({success:false,error:"Only a Draft prepared by another authorized staff may be approved"},409);
  const r=await env.DB.prepare("UPDATE hrm_final_settlements SET status='approved',approved_by=?,approved_at=datetime('now') WHERE id=? AND status='draft' AND prepared_by<>?").bind(s.staffId,settlementId,s.staffId).run();
  if(!r.meta.changes)return json({success:false,error:"Settlement already processed"},409);
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.settlement.approve','hrm','settlement',?,?,?)")
   .bind(s.staffId,String(settlementId),JSON.stringify({status:"draft"}),JSON.stringify({status:"approved",amount:row.net_amount})).run();
  return json({success:true,message:"Final settlement approved. Payment remains a separate authorized step."});
 }
 if(op==="paid"){
  if(!can(s,"hrm.settlement.record"))return json({success:false,error:"Settlement payment recording permission required"},403);
  if(row.status!=="approved"||row.approved_by===s.staffId)return json({success:false,error:"Payment must be recorded by someone other than the approver"},409);
  if(Number(row.net_amount)<=0)return json({success:false,error:"Zero-value settlement requires HR closure, not a payment transaction"},409);
  const method=String(b.payment_method||""),ref=typeof b.payment_reference==="string"?b.payment_reference.trim():"",day=b.payment_date;
  const now=new Date(Date.now()+21600000).toISOString().slice(0,10);
  if(!["bank_transfer","cash","bkash","nagad","cheque","other"].includes(method)||ref.length<4||ref.length>120||!goodDay(day)||day>now)
   return json({success:false,error:"Verified payment method, unique reference (4–120) and valid paid date required"},400);
  try{
   const r=await env.DB.prepare("UPDATE hrm_final_settlements SET status='paid',paid_by=?,paid_at=datetime('now'),payment_method=?,payment_reference=?,payment_date=? WHERE id=? AND status='approved' AND approved_by<>?")
     .bind(s.staffId,method,ref,day,settlementId,s.staffId).run();
   if(!r.meta.changes)return json({success:false,error:"Settlement changed, refresh"},409);
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.settlement.paid','hrm','settlement',?,?,?)")
     .bind(s.staffId,String(settlementId),JSON.stringify({status:"approved"}),JSON.stringify({status:"paid",amount:row.net_amount,method,reference:ref,payment_date:day})).run();
   return json({success:true,message:"Final settlement payment evidence recorded. ERP did not transfer funds."});
  }catch{return json({success:false,error:"Duplicate payment reference or record already processed"},409);}
 }
 return json({success:false,error:"Unknown operation"},400);
}
