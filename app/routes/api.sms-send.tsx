import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { listActionGranted, listForStaff, readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";
import { getSmsConfig, isSmsModuleEnabled, sendSms } from "../lib/sms";

const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const phoneNumber=(value:unknown)=>{const raw=String(value||"").trim();if(!/^[+\d\s().-]+$/.test(raw))return null;let digits=raw.replace(/\D/g,"");if(/^01[3-9]\d{8}$/.test(digits))digits="88"+digits;return /^8801[3-9]\d{8}$/.test(digits)?digits:null;};
async function authorized(input:LoaderFunctionArgs|ActionFunctionArgs,id:number){
  const env=input.context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,input.request);
  if(!actor)throw json({success:false,error:"Authentication required."},401);
  if(!hasPermission(actor,"customers.view"))throw json({success:false,error:"Customer view permission required."},403);
  if(!await isSmsModuleEnabled(env.DB))throw json({success:false,skipped:true,error:"SMS module is disabled."},403);
  const admin=actor.role==="admin"||actor.role==="super_admin",scope=admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,args=admin?[]:[actor.staffId];
  const customer=await env.DB.prepare(`SELECT c.id,c.name,c.client_code,c.phone,c.mobile_number FROM customers c WHERE c.id=? AND c.archived_at IS NULL${scope}`).bind(id,...args).first<Record<string,any>>();
  if(!customer)throw json({success:false,error:"Customer unavailable."},404);
  const storedPhone=String(customer.phone||customer.mobile_number||"");
  for(const list of ["clients","billing"] as const){
    const layout=await mergeTable(env.DB,list,await readListLayout(env.DB,list),await tableSettings(env.DB,list));
    if(!listActionGranted(actor,layout,"message"))throw json({success:false,error:"Message action permission required."},403);
    await listForStaff(env.DB,actor,list,[customer],layout);
  }
  const phone=phoneNumber(customer.phone||customer.mobile_number),config=await getSmsConfig(env.DB);
  let gatewayReady=false;try{gatewayReady=Boolean(config?.apiUrl&&new URL(config.apiUrl).protocol==="https:");}catch{/* Invalid gateway stays unavailable. */}
  return {db:env.DB,actor,customer,phone,storedPhone,scope,args,gatewayReady,canSend:hasPermission(actor,"billing.create_invoice")};
}
export async function loader(input:LoaderFunctionArgs){
  const raw=new URL(input.request.url).searchParams.get("customer_id")||"",id=Number(raw);
  if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(id))return json({success:false,error:"Valid customer required."},400);
  try{const a=await authorized(input,id);return json({success:true,customer_id:id,name:a.customer.name,client_code:a.customer.client_code,phone:a.phone,can_send:a.canSend,gateway_ready:a.gatewayReady});}
  catch(error){if(error instanceof Response)return error;throw error;}
}
export async function action(input:ActionFunctionArgs){
  if(input.request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  if(!isSameOrigin(input.request))return json({success:false,error:"Invalid request origin."},403);
  if(!(input.request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return json({success:false,error:"JSON request required."},415);
  const raw=await input.request.text();if(raw.length>10000)return json({success:false,error:"Message is too long."},413);
  let body:Record<string,unknown>;try{body=JSON.parse(raw);}catch{return json({success:false,error:"Malformed JSON."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,error:"Invalid request."},400);
  const id=Number(body.customer_id),message=typeof body.message==="string"?body.message.trim():"",requestId=String(body.request_id||"");
  if(!Number.isSafeInteger(id)||id<1||!message||message.length>640||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)||!/^[-a-f0-9]{36}$/i.test(requestId))return json({success:false,error:"Choose a customer and enter a message of 1–640 characters."},400);
  try{
    const a=await authorized(input,id);
    if(!a.canSend)return json({success:false,error:"Invoice notification permission required."},403);
    if(!a.phone)return json({success:false,error:"A readable, valid customer mobile number is required."},400);
    if(!a.gatewayReady)return json({success:false,error:"SMS gateway is not configured."},503);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(message))),v=>v.toString(16).padStart(2,"0")).join("");
    const requestPath="json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id')";
    const existing=await a.db.prepare(`SELECT entity_id,staff_id,message FROM system_logs WHERE category='sms' AND ${requestPath}=? LIMIT 1`).bind(requestId).first<{entity_id:number;staff_id:number;message:string}>();
    if(existing){const state=JSON.parse(existing.message);if(existing.entity_id!==id||existing.staff_id!==a.actor.staffId||state.message_hash!==hash)return json({success:false,error:"Message request has already been used."},409);return json({success:state.status==="accepted",customer_id:id,status:state.status,error:state.status==="accepted"?undefined:"This message was already submitted. Check its status before sending again."},state.status==="accepted"?200:409);}
    const audit={action:"customer_sms",request_id:requestId,message_hash:hash,phone:"***"+a.phone.slice(-4),status:"sending"};
    // The claim and scope/contact recheck are one SQLite statement. A repeated
    // browser request cannot submit the same message to the gateway twice.
    const claim=await a.db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id)
      SELECT 'info','sms',?,'customer',c.id,? FROM customers c WHERE c.id=? AND c.archived_at IS NULL${a.scope}
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND COALESCE(NULLIF(c.phone,''),c.mobile_number,'')=?
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category='sms' AND ${requestPath}=?)
      AND (SELECT COUNT(*) FROM system_logs WHERE category='sms' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<30`)
      .bind(JSON.stringify(audit),a.actor.staffId,id,...a.args,a.storedPhone,requestId,a.actor.staffId).run();
    if(!claim.meta.changes)return json({success:false,error:"Message already submitted, customer changed, or sending limit reached. Refresh before continuing."},409);
    const outcome=await sendSms(a.db,a.phone,message),status=outcome.success?"accepted":outcome.skipped?"skipped_off":/^HTTP 4\d\d$/.test(outcome.error||"")?"rejected":"unknown";
    await a.db.prepare("UPDATE system_logs SET level=?,message=? WHERE id=? AND staff_id=? AND entity_id=?")
      .bind(outcome.success?"info":"warning",JSON.stringify({...audit,status}),claim.meta.last_row_id,a.actor.staffId,id).run();
    return json({success:outcome.success,customer_id:id,status,message:outcome.success?"Message submitted to the SMS gateway.":undefined,error:outcome.success?undefined:outcome.skipped?"SMS module is disabled.":"Delivery could not be confirmed. Check the gateway before sending again."},outcome.success?200:outcome.skipped?403:502);
  }catch(error){if(error instanceof Response)return error;throw error;}
}
