import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, verifyPassword, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { listActionGranted, listForStaff, readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";
import { getSmsConfig, isSmsModuleEnabled, sendSms, renderSmsTemplate, SMS_GATEWAY_PRESETS, smsGatewayCredentialFields, type SmsGatewayProvider } from "../lib/sms";
import { saveSmsGatewayCredentials, revealSmsGatewayCredentials, sendSmsViaVault, smsGatewayConfigured, type SmsVaultContext } from "../lib/sms-vault.server";

const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const phoneNumber=(value:unknown)=>{const raw=String(value||"").trim();if(!/^[+\d\s().-]+$/.test(raw))return null;let digits=raw.replace(/\D/g,"");if(/^01[3-9]\d{8}$/.test(digits))digits="88"+digits;return /^8801[3-9]\d{8}$/.test(digits)?digits:null;};
async function authorized(input:LoaderFunctionArgs|ActionFunctionArgs,id:number){
  const env=input.context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,input.request);
  if(!actor)throw json({success:false,error:"Authentication required."},401);
  if(!hasPermission(actor,"customers.view"))throw json({success:false,error:"Customer view permission required."},403);
  // Legacy customer/contact, settings and audit tables are installation-scoped.
  // Match the existing vault suite boundary before any customer or gateway read.
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)
    throw json({success:false,error:"Isolated installation required."},403);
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

  const mode=String(body.action??new URL(input.request.url).searchParams.get("action")??"individual");
  if(mode==="save_gateway"||mode==="reveal"||mode==="test"||mode==="bulk"||mode==="scheduled"||mode==="individual"&&("provider" in body||"template" in body)){
    try{return await suiteAction(input,body,mode);}
    catch(error){if(error instanceof Response)return error;return json({success:false,error:"SMS operation unavailable."},503);}
  }
  if(mode!=="individual")return json({success:false,error:"Unsupported SMS action."},400);
  return sendIndividual(input,body);
}

type SelectedVault={ctx:SmsVaultContext;provider:SmsGatewayProvider};
type SmsSuiteEnv=AuthEnv & {SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};
function providerSelection(env:SmsSuiteEnv,raw:unknown):SelectedVault{
  // Legacy customer and settings tables are installation-scoped. Do not
  // enable new secret access or dispatch in a shared/managed database.
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)
    throw json({success:false,error:"Isolated installation required."},403);
  if(typeof raw!=="string"||!Object.prototype.hasOwnProperty.call(SMS_GATEWAY_PRESETS,raw))
    throw json({success:false,error:"Select a valid gateway."},400);
  if(!/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY||""))
    throw json({success:false,error:"SMS vault unavailable."},503);
  let parsed:unknown;
  try{parsed=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}");}catch{throw json({success:false,error:"Gateway configuration unavailable."},503);}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw json({success:false,error:"Gateway configuration unavailable."},503);
  const approvedEndpoints:Partial<Record<SmsGatewayProvider,string>>={};
  for(const key of Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]){
    const value=(parsed as Record<string,unknown>)[key];
    if(typeof value==="string")approvedEndpoints[key]=value;
  }
  return {ctx:{db:env.DB,tenantId:"owner_standalone",rootSecret:env.SMS_VAULT_ROOT_KEY!,approvedEndpoints},provider:raw as SmsGatewayProvider};
}
async function suiteAction(input:ActionFunctionArgs,body:Record<string,unknown>,mode:string):Promise<Response>{
  const env=input.context.cloudflare.env as SmsSuiteEnv;
  const actor=await getStaffSession(env,input.request);
  if(!actor)return json({success:false,error:"Authentication required."},401);
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)
    return json({success:false,error:"Isolated installation required."},403);
  if(!await isSmsModuleEnabled(env.DB))return json({success:false,skipped:true,error:"SMS module is disabled."},403);
  const admin=(actor.role==="admin"||actor.role==="super_admin")&&hasPermission(actor,"roles.manage");
  if(mode==="reveal"||mode==="save_gateway"){
    if(!admin)return json({success:false,error:"Administrator permission required."},403);
    const selected=providerSelection(env,body.provider);
    // Accept only a bounded object of string fields. Never accept tenant IDs,
    // endpoint URLs, or a live-enable flag from the credential payload.
    let credentialsToSave:Record<string,string>|undefined;
    if(mode==="save_gateway"){
      const value=body.credentials;
      if(!value||typeof value!=="object"||Array.isArray(value))return json({success:false,error:"Gateway credentials required."},400);
      const entries=Object.entries(value);
      if(!entries.length||entries.length>20||entries.some(([key,val])=>!(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key))||typeof val!=="string"||!val.trim()||val.length>2048||/[\r\n\u0000]/.test(val)||["__proto__","constructor","prototype"].includes(key)))
        return json({success:false,error:"Invalid gateway credentials."},400);
      const requiredFields=smsGatewayCredentialFields(selected.provider);
      if(entries.length!==requiredFields.length||requiredFields.some(key=>!Object.prototype.hasOwnProperty.call(value,key)))
        return json({success:false,error:"Provide exactly the selected gateway's credential fields."},400);
      credentialsToSave=Object.fromEntries(entries) as Record<string,string>;
    }
    const password=body.password;
    if(typeof password!=="string"||!password.length||password.length>1024)return json({success:false,error:"Current password required."},400);
    // Atomic admission prevents parallel password attempts bypassing the limit.
    const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-reauth',?,? WHERE (SELECT COUNT(*) FROM system_logs WHERE category='sms-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<5")
      .bind(JSON.stringify({action:mode==="save_gateway"?"save_attempt":"reveal_attempt",provider:selected.provider}),actor.staffId,actor.staffId).run();
    if(!claim.success)return json({success:false,error:"Re-authentication audit unavailable."},503);
    if(Number(claim.meta.changes)!==1)return json({success:false,error:"Too many re-authentication attempts."},429);
    const row=await env.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE a.staff_id=? AND s.is_active=1").bind(actor.staffId).first<Record<string,unknown>>();
    const iterations=row?.password_iterations??row?.iterations;
    if(!row||typeof row.password_hash!=="string"||typeof row.password_salt!=="string"||typeof iterations!=="number"||
      !await verifyPassword(password,row.password_hash,row.password_salt,iterations))
      return json({success:false,error:"Re-authentication failed."},403);
    const current=await getStaffSession(env,input.request);
    if(!current||current.staffId!==actor.staffId||!(current.role==="admin"||current.role==="super_admin")||!hasPermission(current,"roles.manage")||!await isSmsModuleEnabled(env.DB))
      return json({success:false,error:"Authorization changed."},403);
    if(mode==="save_gateway"){
      if(!credentialsToSave)return json({success:false,error:"Gateway credentials required."},400);
      await saveSmsGatewayCredentials(selected.ctx,selected.provider,credentialsToSave,actor.staffId);
      return json({success:true,provider:selected.provider,configured:true});
    }
    const credentials=await revealSmsGatewayCredentials(selected.ctx,selected.provider,actor.staffId);
    return json({success:true,provider:selected.provider,credentials});
  }
  if(!hasPermission(actor,"customers.view")||!hasPermission(actor,"billing.create_invoice"))
    return json({success:false,error:"Message permission required."},403);
  if(mode==="scheduled"){
    // No durable arbitrary-message consumer exists in this route. Never
    // falsely acknowledge a scheduled send or overload the invoice queue.
    return json({success:false,error:"Scheduled custom SMS requires the durable background dispatcher.",status:"not_available"},501);
  }
  let selected:SelectedVault|undefined;
  if(mode==="test"||"provider" in body){
    if(mode==="test"&&!admin)return json({success:false,error:"Administrator permission required."},403);
    selected=providerSelection(env,body.provider);
    if(env.SMS_VAULT_LIVE_ENABLED!=="1"||!await smsGatewayConfigured(selected.ctx,selected.provider))
      return json({success:false,error:"Encrypted gateway is not enabled for sending."},503);
  }
  if(mode==="bulk"){
    const ids=body.customer_ids;
    const batchId=body.request_id;
    if(!Array.isArray(ids)||ids.length<1||ids.length>5||ids.some(id=>typeof id!=="number"||!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length||
      typeof batchId!=="string"||!/^[-a-f0-9]{36}$/i.test(batchId))
      return json({success:false,error:"Select 1–5 distinct customer IDs and a valid batch request ID."},400);
    if(typeof body.template!=="string"&&typeof body.message!=="string")return json({success:false,error:"Message or template required."},400);
    // Authorize every target before external I/O; the individual handler
    // rechecks the target and uses its existing atomic send claim.
    for(const id of ids){
      const a=await authorized(input,id);
      if(!a.canSend||!a.phone)return json({success:false,error:"A selected customer is unavailable."},403);
      if(typeof body.template==="string")renderSmsTemplate(body.template,{customer_name:String(a.customer.name??""),customer_code:String(a.customer.client_code??"")});
    }
    const results:Array<{customer_id:number;status:number;success:boolean}>=[];
    for(const id of ids){
      if(!await isSmsModuleEnabled(env.DB))break;
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(batchId+":"+id))),v=>v.toString(16).padStart(2,"0")).join("");
      const requestId=digest.slice(0,8)+"-"+digest.slice(8,12)+"-"+digest.slice(12,16)+"-"+digest.slice(16,20)+"-"+digest.slice(20,32);
      const response=await sendIndividual(input,{...body,customer_id:id,request_id:requestId},selected);
      results.push({customer_id:id,status:response.status,success:response.ok});
    }
    return json({success:results.length===ids.length&&results.every(row=>row.success),results,unattempted:ids.length-results.length});
  }
  // Tests use a real authorized customer contact, not an arbitrary recipient
  // supplied by the caller; the same idempotency and permission gates apply.
  return sendIndividual(input,body,selected);
}

async function sendIndividual(input:ActionFunctionArgs,body:Record<string,unknown>,selected?:SelectedVault):Promise<Response>{
  const id=Number(body.customer_id),requestId=String(body.request_id||"");
  let message=typeof body.message==="string"?body.message.trim():"";
  if(typeof body.template==="string"){
    if(!Number.isSafeInteger(id)||id<1)return json({success:false,error:"Valid customer required."},400);
    const a=await authorized(input,id);
    try{message=renderSmsTemplate(body.template,{customer_name:String(a.customer.name??""),customer_code:String(a.customer.client_code??"")}).message.trim();}
    catch{return json({success:false,error:"Invalid template or variable."},400);}
  }

  if(!Number.isSafeInteger(id)||id<1||!message||message.length>640||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)||!/^[-a-f0-9]{36}$/i.test(requestId))return json({success:false,error:"Choose a customer and enter a message of 1–640 characters."},400);
  try{
    const a=await authorized(input,id);
    if(!a.canSend)return json({success:false,error:"Invoice notification permission required."},403);
    if(!a.phone)return json({success:false,error:"A readable, valid customer mobile number is required."},400);
    if(!selected&&!a.gatewayReady)return json({success:false,error:"SMS gateway is not configured."},503);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(selected?JSON.stringify([selected.provider,message]):message))),v=>v.toString(16).padStart(2,"0")).join("");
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
    const outcome=selected?await sendSmsViaVault(selected.ctx,selected.provider,a.phone,message):await sendSms(a.db,a.phone,message),status=outcome.success?"accepted":outcome.skipped?"skipped_off":/^HTTP 4\d\d$/.test(outcome.error||"")?"rejected":"unknown";
    await a.db.prepare("UPDATE system_logs SET level=?,message=? WHERE id=? AND staff_id=? AND entity_id=?")
      .bind(outcome.success?"info":"warning",JSON.stringify({...audit,status}),claim.meta.last_row_id,a.actor.staffId,id).run();
    return json({success:outcome.success,customer_id:id,status,message:outcome.success?"Message submitted to the SMS gateway.":undefined,error:outcome.success?undefined:outcome.skipped?"SMS module is disabled.":"Delivery could not be confirmed. Check the gateway before sending again."},outcome.success?200:outcome.skipped?403:502);
  }catch(error){if(error instanceof Response)return error;throw error;}
}
