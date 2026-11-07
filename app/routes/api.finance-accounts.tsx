import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||(!hasPermission(s,"payments.ledger.view")&&!hasPermission(s,"payments.accounts.manage")))return Response.json({success:false,error:"Finance account permission required"},{status:403});
 const {results}=await env.DB.prepare("SELECT a.id,a.account_name,a.account_type,a.status,a.created_at,COALESCE(SUM(CASE WHEN l.direction='in' THEN l.amount ELSE -l.amount END),0) AS balance FROM finance_accounts a LEFT JOIN finance_ledger_entries l ON l.account_id=a.id GROUP BY a.id ORDER BY a.account_name").all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.accounts.manage"))return Response.json({success:false,error:"Finance account management permission required"},{status:403});
 if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415});
 let b:any;try{b=await request.json()}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400})}
 const name=typeof b?.account_name==="string"?b.account_name.trim().slice(0,80):"";
 const type=["cash","bank","mobile_wallet","other"].includes(b?.account_type)?b.account_type:"other";
 if(!name)return Response.json({success:false,error:"Account name is required"},{status:400});
 try{await env.DB.prepare("INSERT INTO finance_accounts(account_name,account_type,created_by) VALUES(?,?,?)").bind(name,type,s.staffId).run();
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(s.staffId,"finance_account.create","finance","finance_account",name,JSON.stringify({name,type})).run();
 return Response.json({success:true,message:"Finance account created"},{status:201})}catch{return Response.json({success:false,error:"Account name already exists or could not be saved"},{status:409})}
}
