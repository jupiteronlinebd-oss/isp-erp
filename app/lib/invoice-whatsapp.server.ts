import { monthlyInvoicePortalUrl } from "./invoice-delivery";
type WhatsappEnv = {
  DB:D1Database;
  WHATSAPP_INVOICE_API?:string;
  PUBLIC_APP_URL?:string;
};
type Config={accessToken:string;phoneNumberId:string;graphVersion:string;template:string;language:string;appSecret:string;verifyToken:string;liveFromMs:number|null};
// Accept canonical UTC and legacy SQLite UTC timestamps, never normalized invalid dates.
function invoiceUtcTimestamp(raw:unknown):number|null {
 if(typeof raw!=="string")return null;
 const match=/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z?$/.exec(raw);
 if(!match)return null;
 const canonical=match[1]+"T"+match[2]+"."+(match[3]||"").padEnd(3,"0")+"Z";
 const ms=Date.parse(canonical);
 return Number.isFinite(ms)&&new Date(ms).toISOString()===canonical?ms:null;
}
export function parseInvoiceWhatsappConfig(raw?: string): Config|null {
  if(!raw)return null;
  try{
    const x=JSON.parse(raw) as Record<string,unknown>;
    const field=(k:string)=>typeof x[k]==="string"?String(x[k]).trim():"";
    const accessToken=field("accessToken"),phoneNumberId=field("phoneNumberId"),graphVersion=field("graphVersion");
    const template=field("template")||"jupiterbd_invoice_ready",language=field("language")||"en_US";
    const appSecret=field("appSecret"),verifyToken=field("verifyToken");
    const starts=field("liveFrom"),liveFromMs=starts?invoiceUtcTimestamp(starts):null;
    if(!accessToken||accessToken.length>5000||!/^\d{6,25}$/.test(phoneNumberId)||!/^v[1-9]\d*\.0$/.test(graphVersion)||!(/^[a-z0-9_]{1,128}$/).test(template)||!(/^[a-z]{2,3}(?:_[A-Z]{2})?$/).test(language)||!appSecret||!verifyToken||verifyToken.length<20)return null;
    if(starts&&(!/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(starts)||liveFromMs===null))return null;
    return {accessToken,phoneNumberId,graphVersion,template,language,appSecret,verifyToken,liveFromMs};
  }catch{return null;}
}
type Row = {
  invoice_id:number; invoice_number:string; amount:number; due_date:string|null;
  phone:string|null; consent_phone:string|null; invoice_current:number; customer_current:number;
  created_at:string;
};
export function invoiceWhatsappPhone(raw:unknown):string|null{
 // Do not turn arbitrary text, multiple contacts or extension markers into a recipient.
 if(typeof raw!=="string")return null;
 const value=raw.trim();
 if(!/^\+?[0-9 ()\.\t-]+$/.test(value)||value.length>64)return null;
 const digits=value.replace(/[^0-9]/g,"");
 const phone=/^01[3-9]\d{8}$/.test(digits)?"88"+digits:digits;
 return /^8801[3-9]\d{8}$/.test(phone)?phone:null;
}
const invoiceContactSql="COALESCE(NULLIF(trim(mobile_number),''),NULLIF(trim(phone),''))";
export async function invoiceWhatsappPreference(db:D1Database,customerId:number) {
 if(!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_whatsapp_delivery'").first())return {available:false,phoneSuffix:null,optedIn:false};
 const r=await db.prepare(`SELECT ${invoiceContactSql} AS phone,x.invoice_whatsapp_phone AS consent FROM customers c
  LEFT JOIN customer_notification_consent x ON x.customer_id=c.id WHERE c.id=? AND c.archived_at IS NULL`).bind(customerId).first<{phone:string|null;consent:string|null}>();
 const phone=invoiceWhatsappPhone(r?.phone);
 return {available:!!r,phoneSuffix:phone?.slice(-4)||null,optedIn:!!phone&&r?.consent===phone};
}
export async function saveInvoiceWhatsappPreference(db:D1Database,customerId:number,on:boolean):Promise<boolean>{
 if(!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_whatsapp_delivery'").first())return false;
 const customer=await db.prepare(`SELECT ${invoiceContactSql} AS phone FROM customers WHERE id=? AND archived_at IS NULL`).bind(customerId).first<{phone:string|null}>();
 const phone=invoiceWhatsappPhone(customer?.phone);
 if(!customer||on&&!phone)return false;
 const result=await db.prepare(`INSERT INTO customer_notification_consent(customer_id,invoice_whatsapp_phone,invoice_whatsapp_consent_at)
  SELECT id,?,CASE WHEN ?=1 THEN datetime('now') END FROM customers
  WHERE id=? AND archived_at IS NULL AND ${invoiceContactSql} IS ?
  ON CONFLICT(customer_id) DO UPDATE SET invoice_whatsapp_phone=excluded.invoice_whatsapp_phone,
    invoice_whatsapp_consent_at=excluded.invoice_whatsapp_consent_at,updated_at=datetime('now')`)
 .bind(on?phone:null,on?1:0,customerId,customer.phone).run();
 return Number(result.meta?.changes)===1;
}
function positiveProviderInteger(value:unknown,max:number):number|null {
 const code=typeof value==="number"?value:typeof value==="string"&&/^[1-9]\d*$/.test(value)?Number(value):NaN;
 return Number.isSafeInteger(code)&&code>0&&code<=max?code:null;
}
function providerErrorCode(value:unknown):number|null {
 return positiveProviderInteger(value,999999999);
}
function receiptTimestamp(value:unknown,nowSeconds:number):number|null {
 const at=positiveProviderInteger(value,nowSeconds+600);
 return at!==null&&at>=1600000000?at:null;
}
function singleProviderMessageId(value:unknown):string|null {
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.hasOwn(value,"error"))return null;
 const messages=(value as {messages?:unknown}).messages;
 if(!Array.isArray(messages)||messages.length!==1)return null;
 const message=messages[0];
 if(!message||typeof message!=="object"||Array.isArray(message))return null;
 const id=message.id;
 return typeof id==="string"&&/^wamid\.[A-Za-z0-9+/=_-]{1,246}$/.test(id)?id:null;
}
type Result={status:"sent"|"failed"|"skipped"|"not_configured"|"unknown"; reason?:string; providerId?:string; providerCode?:number|null};
export async function sendInvoiceWhatsapp(env: WhatsappEnv, row: Row, request: typeof fetch=fetch):Promise<Result>{
  const config=parseInvoiceWhatsappConfig(env.WHATSAPP_INVOICE_API);
  if(!config)return {status:"not_configured",reason:"provider_setup"};
  if(config.liveFromMs===null||config.liveFromMs>Date.now())return {status:"skipped",reason:"disabled"};
  const created=invoiceUtcTimestamp(row.created_at);
  const now=Date.now();
  if(created===null||created<config.liveFromMs||created>now)return {status:"skipped",reason:"before_activation"};
  if(now-created>86400000)return {status:"skipped",reason:"expired"};
  if(row.invoice_current!==1||row.customer_current!==1)return {status:"skipped",reason:"unavailable_invoice"};
  const phone=invoiceWhatsappPhone(row.phone);
  if(!phone)return {status:"skipped",reason:"missing_phone"};
  if(row.consent_phone!==phone)return {status:"skipped",reason:"no_consent"};
  const {phoneNumberId:id,graphVersion:version,template,language:lang,accessToken:token}=config;
  const portal=monthlyInvoicePortalUrl(env.PUBLIC_APP_URL);
  try{
    const response=await request(`https://graph.facebook.com/${version}/${id}/messages`,{
      method:"POST",redirect:"error",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},signal:AbortSignal.timeout(12000),
      body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to:phone,type:"template",template:{name:template,language:{code:lang},components:[{type:"body",parameters:[row.invoice_number, "BDT "+Number(row.amount).toFixed(2), row.due_date||"See customer portal", portal].map(text=>({type:"text",text}))}]}}),
    });
    // Never follow redirects with invoice contents or treat an ambiguous transport outcome as a definite rejection.
    if(response.redirected||response.status===408||response.status===409||response.status===425||(response.status>=300&&response.status<400)||response.status>=500)return {status:"unknown",reason:"uncertain"};
    if(response.status===401||response.status===403)return {status:"failed",reason:"provider_auth"};
    if(response.status===429)return {status:"failed",reason:"provider_limit"};
    if(response.status===400||response.status===404){
      const body=await response.json().catch(()=>null) as {error?:{code?:unknown}}|null;
      const providerCode=providerErrorCode(body?.error?.code);
      return {status:"failed",reason:providerCode===190||providerCode===200||providerCode===131031?"provider_auth":"provider_template",providerCode};
    }
    if(!response.ok)return {status:"failed",reason:"provider_rejected"};
    const providerId=singleProviderMessageId(await response.json());
    return providerId?{status:"sent",providerId}:{status:"unknown",reason:"uncertain"};
  }catch{return {status:"unknown",reason:"uncertain"};}
}
export async function dispatchInvoiceWhatsapp(env: WhatsappEnv, limit=12):Promise<void>{
  const config=parseInvoiceWhatsappConfig(env.WHATSAPP_INVOICE_API);
  if(!config||config.liveFromMs===null||config.liveFromMs>Date.now())return;
  const db=env.DB;
  if(!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_whatsapp_delivery'").first())return;
  // An interrupted request may have been accepted. Do not automatically resend.
  await db.prepare("UPDATE invoice_whatsapp_delivery SET status='unknown',reason='uncertain',updated_at=datetime('now') WHERE status='sending' AND updated_at<datetime('now','-30 minutes')").run();
  await db.prepare("UPDATE invoice_whatsapp_delivery SET status='skipped',reason='expired',updated_at=datetime('now') WHERE status='queued' AND created_at>=datetime(?) AND created_at<datetime('now','-24 hours')").bind(new Date(config.liveFromMs).toISOString()).run();
  const {results}=await db.prepare("SELECT invoice_id FROM invoice_whatsapp_delivery WHERE status='queued' AND created_at>=datetime(?) ORDER BY created_at,invoice_id LIMIT ?").bind(new Date(config.liveFromMs).toISOString(),limit).all<{invoice_id:number}>();
  for(const job of results||[]){
    const claim=await db.prepare("UPDATE invoice_whatsapp_delivery SET status='sending',dispatched_at=datetime('now'),updated_at=datetime('now') WHERE invoice_id=? AND status='queued'").bind(job.invoice_id).run();
    if(Number(claim.meta?.changes)!==1)continue;
    const row=await db.prepare(`SELECT i.id AS invoice_id,i.invoice_number,i.amount,i.due_date,
      COALESCE(NULLIF(trim(c.mobile_number),''),NULLIF(trim(c.phone),'')) AS phone,
      x.invoice_whatsapp_phone AS consent_phone,
      CASE WHEN i.archived_at IS NULL AND lower(i.status) NOT IN ('cancelled','canceled') THEN 1 ELSE 0 END AS invoice_current,
      CASE WHEN c.id IS NOT NULL AND c.archived_at IS NULL THEN 1 ELSE 0 END AS customer_current,
      i.created_at
      FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id
      LEFT JOIN customer_notification_consent x ON x.customer_id=c.id WHERE i.id=?`).bind(job.invoice_id).first<Row>();
    const result:Result=row?await sendInvoiceWhatsapp(env,row):{status:"skipped",reason:"unavailable_invoice"};
    const saved=await db.prepare(`UPDATE invoice_whatsapp_delivery SET status=?,reason=?,provider_message_id=?,provider_error_code=?,updated_at=datetime('now')
      WHERE invoice_id=? AND status='sending' AND (? IS NULL OR NOT EXISTS (
        SELECT 1 FROM invoice_whatsapp_delivery WHERE provider_message_id=? AND invoice_id<>?))`)
      .bind(result.status,result.reason||null,result.providerId||null,result.providerCode||null,job.invoice_id,result.providerId||null,result.providerId||null,job.invoice_id).run();
    // A reused provider ID must never be attached to another invoice. The send may
    // already have happened: leave it unconfirmed and continue without replay.
    if(result.providerId&&Number(saved.meta?.changes)===0){
      await db.prepare("UPDATE invoice_whatsapp_delivery SET status='unknown',reason='uncertain',updated_at=datetime('now') WHERE invoice_id=? AND status='sending'")
        .bind(job.invoice_id).run();
    }
  }
}

function equalText(a:string,b:string):boolean {
 if(a.length!==b.length)return false;
 let difference=0;
 for(let i=0;i<a.length;i++)difference|=a.charCodeAt(i)^b.charCodeAt(i);
 return difference===0;
}
const maxWebhookBytes=131072;
async function readWebhookBytes(request:Request):Promise<ArrayBuffer|null>{
 if(Number(request.headers.get("content-length")||0)>maxWebhookBytes||!request.body)return null;
 const reader=request.body.getReader(), chunks:Uint8Array[]= []; let bytes=0;
 for(;;){
  const x=await reader.read();
  if(x.done)break;
  bytes+=x.value.byteLength;
  if(bytes>maxWebhookBytes){await reader.cancel();return null;}
  chunks.push(x.value);
 }
 const data=new Uint8Array(bytes);let offset=0;
 for(const c of chunks){data.set(c,offset);offset+=c.length;}
 return data.buffer;
}
export async function invoiceWhatsappWebhook(request:Request,env:WhatsappEnv):Promise<Response>{
 const config=parseInvoiceWhatsappConfig(env.WHATSAPP_INVOICE_API);
 if(!config)return new Response(null,{status:404});
 const url=new URL(request.url);
 if(request.method==="GET"){
  const challenge=url.searchParams.get("hub.challenge")||"";
  if(url.searchParams.get("hub.mode")!=="subscribe"||!/^[0-9A-Za-z_-]{1,150}$/.test(challenge)||!equalText(url.searchParams.get("hub.verify_token")||"",config.verifyToken))
   return new Response(null,{status:403});
  return new Response(challenge,{headers:{"Content-Type":"text/plain","Cache-Control":"no-store"}});
 }
 if(request.method!=="POST")return new Response(null,{status:405});
 const signature=request.headers.get("x-hub-signature-256")||"";
 if(!/^sha256=[\da-f]{64}$/i.test(signature))return new Response(null,{status:403});
 const bytes=await readWebhookBytes(request);
 if(!bytes)return new Response(null,{status:413});
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(config.appSecret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
 const digest=Uint8Array.from(signature.slice(7).match(/../g)!,x=>parseInt(x,16));
 if(!await crypto.subtle.verify("HMAC",key,digest,bytes))return new Response(null,{status:403});
 let parsed:any;try{parsed=JSON.parse(new TextDecoder().decode(bytes));}catch{return new Response(null,{status:400});}
 if(parsed?.object!=="whatsapp_business_account")return new Response(null,{status:204});
 const db=env.DB;
 if(!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_whatsapp_delivery'").first())return new Response(null,{status:503});
 const events:{id:string;status:string;at:number;reason:string|null;code:number|null}[]=[];
 for(const entry of Array.isArray(parsed.entry)?parsed.entry:[]){
 for(const change of Array.isArray(entry?.changes)?entry.changes:[]){
  if(change?.field!=="messages"||change?.value?.metadata?.phone_number_id!==config.phoneNumberId)continue;
  for(const receipt of Array.isArray(change?.value?.statuses)?change.value.statuses:[]){
   const id=receipt?.id,status=receipt?.status,at=receiptTimestamp(receipt?.timestamp,Math.floor(Date.now()/1000));
   if(typeof id!=="string"||!/^wamid\.[A-Za-z0-9+/=_-]{1,246}$/.test(id)||!["sent","delivered","read","failed"].includes(status)||at===null)continue;
   if(events.length>=100)return new Response(null,{status:413});
   events.push({id,status,at,reason:status==="failed"?"delivery_failed":null,code:status==="failed"?providerErrorCode(receipt?.errors?.[0]?.code):null});
  }
 }}
 // Webhook may beat the send response. Ask Meta to retry only while a recent
 // send is in flight, without retaining unknown message IDs or raw payloads.
 let unmatched=false;
 for(const event of events){
  const exists=await db.prepare("SELECT 1 FROM invoice_whatsapp_delivery WHERE provider_message_id=?").bind(event.id).first();
  if(!exists){unmatched=true;continue;}
  await db.prepare(`UPDATE invoice_whatsapp_delivery SET status=?,reason=?,provider_error_code=?,provider_status_at=?,updated_at=datetime('now')
    WHERE provider_message_id=? AND (provider_status_at IS NULL OR provider_status_at<=?)
      AND (status<>'read') AND (status<>'delivered' OR ?='read')
      AND (status<>'failed' OR ? IN ('delivered','read'))`)
   .bind(event.status,event.reason,event.code,event.at,event.id,event.at,event.status,event.status).run();
 }
 if(unmatched&&await db.prepare("SELECT 1 FROM invoice_whatsapp_delivery WHERE status='sending' AND dispatched_at>=datetime('now','-2 minutes') LIMIT 1").first())return new Response(null,{status:503});
 return new Response(null,{status:204});
}
