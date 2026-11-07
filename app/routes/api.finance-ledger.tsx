import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s||(!hasPermission(s,"payments.ledger.view")&&!hasPermission(s,"payments.branch_ledger.view")&&s.role!=="admin"&&s.role!=="super_admin"))return Response.json({success:false,error:"Ledger view permission required"},{status:403});
 const url=new URL(request.url),accountId=Number(url.searchParams.get("account_id")||0),admin=s.role==="admin"||s.role==="super_admin";
 const scope=admin?null:await env.DB.prepare("SELECT 1 AS ok FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(s.staffId).first();
 if(!admin&&!scope)return Response.json({success:true,data:[]},{headers:{"Cache-Control":"no-store"}});
 const owner=admin?"1=1":"EXISTS(SELECT 1 FROM staff_branch_scopes x WHERE x.staff_id=? AND x.branch_id=l.branch_id AND (x.pop_id IS NULL OR x.pop_id=l.pop_id))";
 const sql="SELECT l.id,l.direction,l.amount,l.currency,l.entry_type,l.reference_type,l.reference_id,l.description,l.created_at,a.account_name,b.name AS branch_name,p.name AS pop_name,s.name AS created_by_name FROM finance_ledger_entries l JOIN finance_accounts a ON a.id=l.account_id LEFT JOIN branches b ON b.id=l.branch_id LEFT JOIN pops p ON p.id=l.pop_id LEFT JOIN staff s ON s.id=l.created_by WHERE (?=0 OR l.account_id=?) AND "+owner+" ORDER BY l.created_at DESC,l.id DESC LIMIT 250";
 const q=env.DB.prepare(sql);const result=admin?await q.bind(accountId,accountId).all():await q.bind(accountId,accountId,s.staffId).all();
 return Response.json({success:true,data:result.results},{headers:{"Cache-Control":"no-store"}});
}
