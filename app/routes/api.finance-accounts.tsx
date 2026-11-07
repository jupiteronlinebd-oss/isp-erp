import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
type Scope={branch_id:number;pop_id:number|null};
async function scopes(env:AuthEnv,staffId:number){const r=await env.DB.prepare("SELECT branch_id,pop_id FROM staff_branch_scopes WHERE staff_id=?").bind(staffId).all<Scope>();return r.results;}
function admin(s:{role:string}){return s.role==="admin"||s.role==="super_admin";}
function allowed(s:{role:string;staffId:number},rows:Scope[],branch:number,pop:number|null){return admin(s)||rows.some(x=>x.branch_id===branch&&(x.pop_id===null||x.pop_id===pop));}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s||(!hasPermission(s,"payments.ledger.view")&&!hasPermission(s,"payments.branch_ledger.view")&&!admin(s)))return Response.json({success:false,error:"Finance ledger permission required"},{status:403});
 const own=admin(s)?[]:await scopes(env,s.staffId);
 const where=admin(s)?"1=1":"EXISTS(SELECT 1 FROM staff_branch_scopes x WHERE x.staff_id=? AND x.branch_id=a.branch_id AND (x.pop_id IS NULL OR x.pop_id=a.pop_id))";
 const sql="SELECT a.id,a.account_name,a.account_type,a.status,a.branch_id,a.pop_id,b.name AS branch_name,p.name AS pop_name,a.created_at,COALESCE(SUM(CASE WHEN l.direction='in' THEN l.amount ELSE -l.amount END),0) AS balance FROM finance_accounts a LEFT JOIN finance_ledger_entries l ON l.account_id=a.id LEFT JOIN branches b ON b.id=a.branch_id LEFT JOIN pops p ON p.id=a.pop_id WHERE "+where+" GROUP BY a.id ORDER BY b.name,p.name,a.account_name";
 const q=env.DB.prepare(sql);const result=admin(s)?await q.all():await q.bind(s.staffId).all();
 const {results:branches}=await env.DB.prepare("SELECT id,branch_code,name FROM branches WHERE status='active' ORDER BY name").all();
 const {results:pops}=await env.DB.prepare("SELECT id,pop_code,name,branch_id FROM pops WHERE status='active' AND branch_id IS NOT NULL ORDER BY name").all();
 const visibleBranches=admin(s)?branches:branches.filter((b:any)=>own.some(x=>x.branch_id===b.id));
 return Response.json({success:true,data:result.results,branches:visibleBranches,pops:pops.filter((p:any)=>admin(s)||allowed(s,own,p.branch_id,p.id))},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s||(!hasPermission(s,"payments.accounts.manage")&&!hasPermission(s,"payments.branch_accounts.manage")&&!admin(s)))return Response.json({success:false,error:"Finance account management permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 const name=typeof b?.account_name==="string"?b.account_name.trim().slice(0,80):"",type=["cash","bank","mobile_wallet","other"].includes(b?.account_type)?b.account_type:"other",opening=Number(b?.opening_balance||0),branch=Number(b?.branch_id),pop=Number(b?.pop_id)||null;
 if(!name||!Number.isFinite(opening)||opening<0||opening>100000000||!Number.isSafeInteger(branch)||branch<=0)return Response.json({success:false,error:"Select a branch, account name and valid opening balance"},{status:400});
 const own=admin(s)?[]:await scopes(env,s.staffId);
 if(!admin(s)&&!allowed(s,own,branch,pop))return Response.json({success:false,error:"This Branch/POP is outside your assigned scope"},{status:403});
 const bRow=await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first();if(!bRow)return Response.json({success:false,error:"Active branch not found"},{status:404});
 if(pop&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active'").bind(pop,branch).first())return Response.json({success:false,error:"Selected POP does not belong to this active branch"},{status:400});
 try{
  const result=await env.DB.prepare("INSERT INTO finance_accounts(account_name,account_type,created_by,branch_id,pop_id) VALUES(?,?,?,?,?)").bind(name,type,s.staffId,branch,pop).run();
  const id=Number(result.meta?.last_row_id);
  const statements:any[]=[];
  if(opening>0)statements.push(env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,branch_id,pop_id) VALUES(?,'in',?,'BDT','opening_balance','finance_account',?,'Opening balance',?,?,?)").bind(id,opening,String(id),s.staffId,branch,pop));
  statements.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(s.staffId,"finance_account.create","finance","finance_account",String(id),JSON.stringify({name,type,opening_balance:opening,branch_id:branch,pop_id:pop})));
  if(statements.length)await env.DB.batch(statements);
  return Response.json({success:true,message:"Branch/POP finance account created"},{status:201});
 }catch{return Response.json({success:false,error:"Account name already exists or account could not be saved"},{status:409});}
}
