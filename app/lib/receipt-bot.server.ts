import {verifyPassword,type StaffSession} from "./auth.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {installationTenant} from "./installation-identity.server";
import {featureEnabled,canManageFeatures} from "./enterprise-controls.server";
import {isSmsModuleEnabled} from "./sms";
import {verifyBotEnvelope,deliverBotMessage,smsGatewayConfigured,saveBotCredentials,type ReceiptBot,type SmsVaultContext} from "./sms-vault.server";
type BotEnv=PaymentPolicyEnv&{SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};
const providers:ReceiptBot[]=["meta_whatsapp_cloud","telegram_bot"];
const response=(text:string,status=200)=>new Response(text,{status,headers:{"Cache-Control":"private,no-store"}});
async function botContext(env:BotEnv,delivery=true):Promise<SmsVaultContext|null>{
 if((delivery&&env.SMS_VAULT_LIVE_ENABLED!=="1")||!/^[0-9a-f]{64}$/i.test(env.SMS_VAULT_ROOT_KEY||"")||!await featureEnabled(env,"receipt_bot")||!await isSmsModuleEnabled(env.DB))return null;
 const tenant=await installationTenant(env);
 return {db:env.DB,tenantId:tenant,rootSecret:env.SMS_VAULT_ROOT_KEY!,approvedEndpoints:JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}")};
}
export async function configureBot(env:BotEnv,actor:StaffSession,f:FormData){
 if(!await canManageFeatures(env,actor))throw new Response("Main ISP administrator required",{status:403});
 const ctx=await botContext(env,false),provider=String(f.get("provider")) as ReceiptBot;
 if(!ctx||!providers.includes(provider)||!ctx.approvedEndpoints[provider])throw new Response("Enable messaging and configure the approved provider endpoint", {status:409});
 const value=(k:string)=>String(f.get(k)||"").trim(),apiKey=value("apiKey");
 const creds:Record<string,string>={apiKey};
 if(provider==="telegram_bot"){
  if(!/^\d+:[A-Za-z0-9_-]+$/.test(apiKey)||!/^[-_A-Za-z0-9]{32,256}$/.test(value("webhookSecret")))throw new Response("Invalid bot token or webhook secret",{status:400});
  creds.webhookSecret=value("webhookSecret");
 }else{
  if(!apiKey||value("appSecret").length<16||value("verifyToken").length<16||!/^\d{4,30}$/.test(value("phoneNumberId")))throw new Response("Invalid WhatsApp account or verification credentials",{status:400});
  for(const k of ["appSecret","verifyToken","phoneNumberId","receiptTemplate","templateLanguage"])creds[k]=value(k);
 }
 const password=String(f.get("current_password")||"");if(!password||password.length>1024)throw new Response("Current password required",{status:403});
 const limit=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-reauth','Bot credential update',? WHERE (SELECT count(*) FROM system_logs WHERE category='sms-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<5").bind(actor.staffId,actor.staffId).run();
 if(!limit.meta.changes)throw new Response("Too many attempts",{status:429});
 const a=await env.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id AND s.is_active=1 WHERE s.id=?").bind(actor.staffId).first<Record<string,unknown>>();
 const rounds=a?.password_iterations??a?.iterations;
 if(!a||typeof a.password_hash!=="string"||typeof a.password_salt!=="string"||typeof rounds!=="number"||!await verifyPassword(password,a.password_hash,a.password_salt,rounds))throw new Response("Authorization rejected",{status:403});
 await saveBotCredentials(ctx,provider,creds,actor.staffId);
}
export async function availableBots(env:BotEnv){
 const ctx=await botContext(env);if(!ctx)return [];
 const values=await Promise.all(providers.map(async p=>ctx.approvedEndpoints[p]&&await smsGatewayConfigured(ctx,p)?p:null));
 return values.filter((p):p is ReceiptBot=>!!p);
}
const digest=async(raw:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw))),b=>b.toString(16).padStart(2,"0")).join("");
export async function portalBot(env:BotEnv,id:number,provider:string,stop:boolean){
 if(!providers.includes(provider as ReceiptBot)||!(await availableBots(env)).includes(provider as ReceiptBot))return {error:"Bot unavailable"};
 const tenant=await installationTenant(env);
 if(stop){await env.DB.batch([env.DB.prepare("DELETE FROM bot_subscriptions WHERE tenant_id=? AND provider=? AND customer_id=?").bind(tenant,provider,id),env.DB.prepare("DELETE FROM bot_pair_codes WHERE tenant_id=? AND provider=? AND customer_id=?").bind(tenant,provider,id)]);return {stopped:true};}
 const code=crypto.randomUUID().replaceAll("-","");
 await env.DB.prepare("INSERT INTO bot_pair_codes VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,provider,customer_id) DO UPDATE SET digest=excluded.digest,expires_ms=excluded.expires_ms").bind(tenant,provider,id,await digest(code),Date.now()+600000).run();
 return {code};
}
type Incoming={id:string;recipient:string;text:string};
export function botMessages(body:any,provider:ReceiptBot,verified:string):Incoming[]{
 if(provider==="telegram_bot"){
  const m=body?.message;
  if(m?.chat?.type!=="private"||!Number.isSafeInteger(m.date)||Math.abs(Date.now()/1000-m.date)>86400||m.from?.id!==m.chat.id||!Number.isSafeInteger(m.chat.id)||m.chat.id<=0||!Number.isSafeInteger(body.update_id)||typeof m.text!=="string")return [];
  return [{id:String(body.update_id),recipient:String(m.chat.id),text:m.text.slice(0,120)}];
 }
 const result:Incoming[]=[];
 if(body?.object!=="whatsapp_business_account"||!Array.isArray(body.entry))return result;
 for(const entry of body.entry)for(const change of Array.isArray(entry?.changes)?entry.changes:[]){
  const v=change?.value;if(change.field!=="messages"||v?.metadata?.phone_number_id!==verified||!Array.isArray(v.messages))continue;
  for(const m of v.messages)if(result.length<50&&Number.isSafeInteger(Number(m?.timestamp))&&Math.abs(Date.now()/1000-Number(m.timestamp))<86400&&/^\d{7,15}$/.test(m?.from)&&typeof m.id==="string"&&m.id.length<=255&&m.type==="text"&&typeof m.text?.body==="string")result.push({id:m.id,recipient:m.from,text:m.text.body.slice(0,120)});
 }
 return result;
}
async function processMessage(ctx:SmsVaultContext,provider:ReceiptBot,m:Incoming){
 const db=ctx.db,tenant=ctx.tenantId,now=Date.now();
 if(!/^(?:\/?(?:bill|receipt|stop)|\/?link [a-f0-9]{32})$/i.test(m.text.trim()))return;
 const mark=db.prepare("INSERT INTO bot_events(tenant_id,provider,event_id) VALUES(?,?,?) ON CONFLICT DO NOTHING").bind(tenant,provider,m.id);
 const link=m.text.trim().match(/^(?:\/link|link) ([a-f0-9]{32})$/i);
 if(link){
  const hash=await digest(link[1].toLowerCase());
  const [event,bound]=await db.batch([mark,db.prepare("INSERT INTO bot_subscriptions SELECT tenant_id,provider,customer_id,?,? FROM bot_pair_codes WHERE tenant_id=? AND provider=? AND digest=? AND expires_ms>? AND changes()=1 ON CONFLICT DO NOTHING").bind(m.recipient,now,tenant,provider,hash,now),
   db.prepare("DELETE FROM bot_pair_codes WHERE tenant_id=? AND provider=? AND digest=? AND changes()=1").bind(tenant,provider,hash)]);
  if(!event.meta.changes||!bound.meta.changes)return;
 }else if(!(await mark.run()).meta.changes)return;
 const binding=await db.prepare("SELECT customer_id FROM bot_subscriptions WHERE tenant_id=? AND provider=? AND recipient=?").bind(tenant,provider,m.recipient).first<{customer_id:number}>();
 if(!binding)return;
 if(/^\/?stop$/i.test(m.text.trim())){await db.prepare("DELETE FROM bot_subscriptions WHERE tenant_id=? AND provider=? AND recipient=?").bind(tenant,provider,m.recipient).run();return;}
 await db.prepare("UPDATE bot_subscriptions SET last_contact_ms=? WHERE tenant_id=? AND provider=? AND recipient=?").bind(now,tenant,provider,m.recipient).run();
 let msg="Linked. Send /bill or /receipt. Send /stop to unlink.";
 if(!link){
  if(/^\/?bill$/i.test(m.text.trim())){
   const row=await db.prepare("SELECT sum(max(0,i.amount-coalesce((SELECT sum(p.amount+coalesce(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'),0))) due FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN('unpaid','partial','overdue')").bind(binding.customer_id).first<{due:number|null}>();
   msg="Outstanding bill / বকেয়া: "+Number(row?.due||0).toFixed(2);
  }else if(/^\/?receipt$/i.test(m.text.trim())){
   const p=await db.prepare("SELECT s.currency,s.amount,s.transaction_id FROM payment_settlements s JOIN payments p ON p.id=s.payment_id AND p.customer_id=s.customer_id WHERE s.customer_id=? AND s.status='auto_settled' AND s.verified_at IS NOT NULL AND p.payment_status='completed' ORDER BY s.id DESC LIMIT 1").bind(binding.customer_id).first<{currency:string;amount:number;transaction_id:string}>();
   msg=p?"Verified receipt / রসিদ: "+p.currency+" "+Number(p.amount).toFixed(2)+" · "+p.transaction_id:"No verified receipt.";
  }else return;
 }
 await deliverBotMessage(ctx,provider,binding.customer_id,m.recipient,msg);
}
export async function botWebhook(env:BotEnv,request:Request){
 const url=new URL(request.url),provider=url.searchParams.get("provider") as ReceiptBot;
 if(!providers.includes(provider))return response("Not found",404);
 const ctx=await botContext(env);if(!ctx)return response("Not found",404);
 if(request.method==="GET"&&provider==="meta_whatsapp_cloud"){
  const challenge=url.searchParams.get("hub.challenge")||"";
  if(url.searchParams.get("hub.mode")!=="subscribe"||!/^\d{1,100}$/.test(challenge)||!await verifyBotEnvelope(ctx,provider,request.headers,new Uint8Array(),url.searchParams.get("hub.verify_token")||""))return response("Forbidden",403);
  return response(challenge);
 }
 if(request.method!=="POST")return response("Method unavailable",405);
 const reader=request.body?.getReader();if(!reader)return response("Empty request",400);
 const chunks:Uint8Array[]=[];let n=0;
 for(;;){const r=await reader.read();if(r.done)break;n+=r.value.length;if(n>65536){await reader.cancel();return response("Too large",413);}chunks.push(r.value);}
 const raw=new Uint8Array(n);let pos=0;for(const chunk of chunks){raw.set(chunk,pos);pos+=chunk.length;}
 const verified=await verifyBotEnvelope(ctx,provider,request.headers,raw);if(!verified)return response("Forbidden",403);
 let data;try{data=JSON.parse(new TextDecoder().decode(raw));}catch{return response("Invalid JSON",400);}
 for(const message of botMessages(data,provider,verified))await processMessage(ctx,provider,message);
 return response("OK");
}
export function queueBotReceipt(db:D1Database,tenant:string,key:string){
 return db.prepare("INSERT INTO bot_receipt_outbox(tenant_id,provider,payment_id,customer_id,recipient) SELECT b.tenant_id,b.provider,p.id,p.customer_id,b.recipient FROM payments p JOIN bot_subscriptions b ON b.customer_id=p.customer_id WHERE p.transaction_id=? AND p.payment_status='completed' AND b.tenant_id=? ON CONFLICT DO NOTHING").bind(key,tenant);
}
export async function dispatchBotReceipts(env:BotEnv){
 const ctx=await botContext(env);if(!ctx)return;
 await env.DB.batch([env.DB.prepare("DELETE FROM bot_pair_codes WHERE tenant_id=? AND expires_ms<=?").bind(ctx.tenantId,Date.now()),env.DB.prepare("DELETE FROM bot_events WHERE tenant_id=? AND created_at<datetime('now','-90 days')").bind(ctx.tenantId)]);
 const {results}=await env.DB.prepare("SELECT o.*,p.amount,s.currency,s.transaction_id FROM bot_receipt_outbox o JOIN payments p ON p.id=o.payment_id AND p.customer_id=o.customer_id JOIN payment_settlements s ON s.payment_id=p.id WHERE o.tenant_id=? AND o.state='pending' AND p.payment_status='completed' AND s.status='auto_settled' AND s.verified_at IS NOT NULL ORDER BY o.created_at LIMIT 15").bind(ctx.tenantId).all<{provider:ReceiptBot;payment_id:number;customer_id:number;recipient:string;amount:number;currency:string;transaction_id:string}>();
 for(const r of results){
  const row=[ctx.tenantId,r.provider,r.payment_id],where=" WHERE tenant_id=? AND provider=? AND payment_id=?";
  const claim=await env.DB.prepare("UPDATE bot_receipt_outbox SET state='sending'"+where+" AND state='pending'").bind(...row).run();if(!claim.meta.changes)continue;
  const amount=r.currency+" "+Number(r.amount).toFixed(2),reference=r.transaction_id;
  let sent=false;
  try{sent=await deliverBotMessage(ctx,r.provider,r.customer_id,r.recipient,"Verified receipt / রসিদ: "+amount+" · "+reference,{amount,reference});}catch{}
  await env.DB.prepare("UPDATE bot_receipt_outbox SET state=?"+where+" AND state='sending'").bind(sent?"accepted":"review",...row).run();
 }
}
