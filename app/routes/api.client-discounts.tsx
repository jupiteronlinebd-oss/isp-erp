import type {ActionFunctionArgs, LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const allowed=(s:any,p:string)=>s&&(hasPermission(s,p)||hasPermission(s,"billing.manage"));
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env; const s=await getStaffSession(env as AuthEnv,request);
 if(!s)return json({error:"Authentication required"},401);
 if(!allowed(s,"customers.view")&&!allowed(s,"billing.discount.request")&&!allowed(s,"billing.discount.approve"))return json({error:"Forbidden"},403);
 const id=Number(new URL(request.url).searchParams.get("customer_id"));
 if(!Number.isSafeInteger(id)||id<=0)return json({error:"Invalid customer"},400);
 const customer=await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(id).first();
 if(!customer)return json({error:"Customer not found"},404);
 const rows=await env.DB.prepare("SELECT * FROM client_discount_requests WHERE customer_id=? ORDER BY id DESC LIMIT 100").bind(id).all();
 return json({requests:rows.results,can_request:!!allowed(s,"billing.discount.request"),can_approve:!!allowed(s,"billing.discount.approve")});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({error:"Method or origin not allowed"},403);
 if(!(request.headers.get("Content-Type")||"").includes("application/json"))return json({error:"JSON required"},415);
 const env=context.cloudflare.env as Env;const s=await getStaffSession(env as AuthEnv,request);
 if(!s)return json({error:"Authentication required"},401);
 let b:any;try{b=await request.json()}catch{return json({error:"Invalid JSON"},400)}
 if(!b||typeof b!=="object"||Array.isArray(b))return json({error:"Invalid body"},400);
 if(b.action==="request"){
  if(!allowed(s,"billing.discount.request"))return json({error:"Forbidden"},403);
  const id=Number(b.customer_id),value=Number(b.discount_value);
  if(!Number.isSafeInteger(id)||id<=0||!Number.isFinite(value)||value<=0||!["fixed","percent"].includes(b.discount_kind)||!["one_time","recurring"].includes(b.discount_scope)||b.discount_kind==="percent"&&value>100||typeof b.reason!=="string"||!b.reason.trim()||b.reason.length>1000)return json({error:"Invalid discount request"},400);
  const c=await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(id).first();if(!c)return json({error:"Customer not found"},404);
  const result=await env.DB.prepare("INSERT INTO client_discount_requests(customer_id,discount_kind,discount_scope,discount_value,reason,requested_by) VALUES(?,?,?,?,?,?)").bind(id,b.discount_kind,b.discount_scope,value,b.reason.trim(),s.staffId).run();
  const rid=result.meta.last_row_id;
  await env.DB.prepare("INSERT INTO client_discount_audit(request_id,actor_id,action,details) VALUES(?,?,'requested',?)").bind(rid,s.staffId,JSON.stringify({kind:b.discount_kind,scope:b.discount_scope,value})).run();
  return json({success:true,id:rid,status:"pending"},201);
 }
 if(b.action==="approve"||b.action==="reject"){
  if(!allowed(s,"billing.discount.approve"))return json({error:"Forbidden"},403);
  const id=Number(b.id);if(!Number.isSafeInteger(id)||id<=0)return json({error:"Invalid request ID"},400);
  const existing=await env.DB.prepare("SELECT requested_by FROM client_discount_requests WHERE id=? AND status='pending'").bind(id).first<{requested_by:number}>();
  if(!existing)return json({error:"Not pending"},409);
  if(existing.requested_by===s.staffId)return json({error:"Self approval not allowed"},403);
  const status=b.action==="approve"?"approved":"rejected";
  const note=typeof b.note==="string"?b.note.slice(0,1000):"";
  const changed=await env.DB.prepare("UPDATE client_discount_requests SET status=?,reviewed_by=?,reviewed_at=datetime('now'),review_note=? WHERE id=? AND status='pending'").bind(status,s.staffId,note,id).run();
  if(!changed.meta.changes)return json({error:"Already reviewed"},409);
  await env.DB.prepare("INSERT INTO client_discount_audit(request_id,actor_id,action,details) VALUES(?,?,?,?)").bind(id,s.staffId,status,note).run();
  return json({success:true,status});
 }
 return json({error:"Unsupported action"},400);
}
