import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.transfer.approve")) return Response.json({success:false,error:"Transfer approval permission required"},{status:403});
  const {results}=await env.DB.prepare("SELECT * FROM payment_transfer_requests WHERE status='pending' ORDER BY created_at ASC LIMIT 100").all();
  return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.transfer.approve")) return Response.json({success:false,error:"Transfer approval permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const id=Number(input.request_id);
  const decision=input.decision==="approve"?"approved":input.decision==="reject"?"rejected":null;
  const reason=typeof input.reason==="string"?input.reason.trim().slice(0,500):"";
  if(!Number.isSafeInteger(id)||id<=0||!decision) return Response.json({success:false,error:"Valid request_id and decision are required"},{status:400});
  const transfer=await env.DB.prepare("SELECT id,request_number,from_account,to_account,amount,requested_by,status FROM payment_transfer_requests WHERE id=?").bind(id).first<{id:number;request_number:string;from_account:string;to_account:string;amount:number;requested_by:number;status:string}>();
  if(!transfer) return Response.json({success:false,error:"Transfer request not found"},{status:404});
  if(transfer.status!=="pending") return Response.json({success:false,error:"Transfer request is no longer pending"},{status:409});
  if(Number(transfer.requested_by)===session.staffId) return Response.json({success:false,error:"You cannot approve or reject your own transfer request"},{status:403});
  try{
    if(decision==="approved"){
      const [from,to]=await Promise.all([
        env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(transfer.from_account).first<{id:number}>(),
        env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(transfer.to_account).first<{id:number}>()
      ]);
      if(!from||!to)return Response.json({success:false,error:"Both source and destination must be created as active Finance Accounts before approval"},{status:409});
      const balance=await env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) AS amount FROM finance_ledger_entries WHERE account_id=?").bind(from.id).first<{amount:number}>();
      if(Number(balance?.amount||0)+0.00001<Number(transfer.amount))return Response.json({success:false,error:"Insufficient ledger balance in the source account"},{status:409});
      const results=await env.DB.batch([
        env.DB.prepare("UPDATE payment_transfer_requests SET status='completed',approved_by=?,approved_at=datetime('now'),completed_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status='pending' AND approved_by IS NULL AND requested_by<>? AND (SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) FROM finance_ledger_entries WHERE account_id=?)>=?").bind(session.staffId,id,session.staffId,from.id,transfer.amount),
        env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'out',?,'BDT','account_transfer','payment_transfer',?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment_transfer' AND reference_id=? AND direction='out' AND entry_type='account_transfer')").bind(from.id,transfer.amount,transfer.request_number,"Transfer to "+transfer.to_account,session.staffId,id,session.staffId,transfer.request_number),
        env.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'in',?,'BDT','account_transfer','payment_transfer',?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment_transfer' AND reference_id=? AND direction='in' AND entry_type='account_transfer')").bind(to.id,transfer.amount,transfer.request_number,"Transfer from "+transfer.from_account,session.staffId,id,session.staffId,transfer.request_number),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs WHERE module='payments' AND entity_type='payment_transfer' AND entity_id=? AND action='payment_transfer.completed')").bind(session.staffId,"payment_transfer.completed","payments","payment_transfer",String(id),JSON.stringify({decision,reason,amount:transfer.amount,from:transfer.from_account,to:transfer.to_account}),id,session.staffId,String(id))
      ]);
      if(Number(results[0]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Transfer request was already processed"},{status:409});
      return Response.json({success:true,message:"Transfer approved and posted to both account ledgers"});
    }
    const results=await env.DB.batch([
      env.DB.prepare("UPDATE payment_transfer_requests SET status='rejected',approved_by=?,approved_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status='pending' AND approved_by IS NULL AND requested_by<>?").bind(session.staffId,id,session.staffId),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='rejected' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs WHERE module='payments' AND entity_type='payment_transfer' AND entity_id=? AND action='payment_transfer.rejected')").bind(session.staffId,"payment_transfer.rejected","payments","payment_transfer",String(id),JSON.stringify({decision,reason}),id,session.staffId,String(id))
    ]);
    if(Number(results[0]?.meta?.changes||0)!==1)return Response.json({success:false,error:"Transfer request was already processed"},{status:409});
    return Response.json({success:true,message:"Transfer request rejected"});
  }catch{return Response.json({success:false,error:"Transfer decision could not be saved; no ledger posting was confirmed"},{status:500});}
}
