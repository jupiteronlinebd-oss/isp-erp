import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const s=await getStaffSession(env,request);
 if(!s||!hasPermission(s,"payments.ledger.view"))return Response.json({success:false,error:"Ledger view permission required"},{status:403});
 const url=new URL(request.url);const accountId=Number(url.searchParams.get("account_id")||0);
 const {results}=await env.DB.prepare("SELECT l.id,l.direction,l.amount,l.currency,l.entry_type,l.reference_type,l.reference_id,l.description,l.created_at,a.account_name,s.name AS created_by_name FROM finance_ledger_entries l JOIN finance_accounts a ON a.id=l.account_id LEFT JOIN staff s ON s.id=l.created_by WHERE (?=0 OR l.account_id=?) ORDER BY l.created_at DESC,l.id DESC LIMIT 250").bind(accountId,accountId).all();
 return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
