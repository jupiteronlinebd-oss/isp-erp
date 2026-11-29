import { isSmsModuleEnabled, SMS_DISABLED_RESULT, SMS_GATEWAY_PRESETS, type SmsGatewayProvider, type SmsResult } from "./sms";
import { encryptMerchant, decryptMerchant } from "./payment-merchant-vault.server";

/** Outbound messaging only. MFS receipt listeners never use this vault.
 * The caller must supply the verified installation identity and secret from
 * trusted server bindings, not request data. This API is not an HTTP endpoint.
 * Provider endpoints must be independently approved by deployment configuration.
 */
export type SmsVaultContext={
  db:D1Database;
  tenantId:string;
  rootSecret:string;
  /** Exact HTTPS endpoint, independently provisioned per provider. */
  approvedEndpoints:Readonly<Partial<Record<SmsGatewayProvider,string>>>;
};
export type SmsGatewayCredentials=Record<string,string>;
type SmsVaultEnvelope={encrypted_credentials:string;encryption_iv:string};
const smsProvider=(p:string):p is SmsGatewayProvider=>Object.prototype.hasOwnProperty.call(SMS_GATEWAY_PRESETS,p);
function smsVaultKey(ctx:SmsVaultContext,provider:SmsGatewayProvider){
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(ctx.tenantId)||!smsProvider(provider)||!/^[a-f0-9]{64}$/i.test(ctx.rootSecret))
    throw new Error("SMS vault context unavailable");
  return "sms_vault:"+ctx.tenantId+":"+provider;
}
function smsVaultScope(ctx:SmsVaultContext,provider:SmsGatewayProvider){
  return {provider:"sms:"+provider,branch_id:0,pop_id:null,environment:"outbound",account_name:ctx.tenantId};
}
function validateSmsCredentials(value:SmsGatewayCredentials){
  const entries=Object.entries(value);
  if(!entries.length||entries.length>20||entries.some(([k,v])=>!/^([a-zA-Z][a-zA-Z0-9_]{0,39})$/.test(k)||typeof v!=="string"||v.length>2048||/[\r\n\u0000]/.test(v)))
    throw new Error("Invalid SMS credentials");
}
async function readSmsVaultEnvelope(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<SmsVaultEnvelope|null>{
  const row=await ctx.db.prepare("SELECT value FROM settings WHERE key=?").bind(smsVaultKey(ctx,provider)).first<{value:string}>();
  if(!row)return null;
  const envelope:unknown=JSON.parse(row.value);
  if(!envelope||typeof envelope!=="object"||!("encrypted_credentials" in envelope)||!("encryption_iv" in envelope)||
    typeof envelope.encrypted_credentials!=="string"||typeof envelope.encryption_iv!=="string")throw new Error("Invalid SMS vault envelope");
  return {encrypted_credentials:envelope.encrypted_credentials,encryption_iv:envelope.encryption_iv};
}
/** Server-only persistence. Caller must enforce admin re-authentication and RBAC.
 * The audit entry and encrypted upsert are atomic. No plaintext in settings or logs.
 */
export async function saveSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider,credentials:SmsGatewayCredentials,staffId:number){
  if(!Number.isSafeInteger(staffId)||staffId<1)throw new Error("Invalid audit actor");
  validateSmsCredentials(credentials);
  const key=smsVaultKey(ctx,provider),scope=smsVaultScope(ctx,provider);
  const envelope=await encryptMerchant(credentials,ctx.rootSecret,[scope.provider,scope.branch_id,scope.pop_id,scope.environment,scope.account_name]);
  await ctx.db.batch([
    ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key,JSON.stringify(envelope)),
    ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"gateway_vault_saved",tenant:ctx.tenantId,provider}),staffId)
  ]);
}
async function openSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<SmsGatewayCredentials>{
  const envelope=await readSmsVaultEnvelope(ctx,provider);
  if(!envelope)throw new Error("SMS gateway not configured");
  return decryptMerchant({...smsVaultScope(ctx,provider),...envelope},ctx.rootSecret);
}
/** Metadata only; never serialize the encrypted envelope or root key. */
export async function smsGatewayConfigured(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<boolean>{
  try{return Boolean(await readSmsVaultEnvelope(ctx,provider));}catch{return false;}
}
function approvedSmsEndpoint(ctx:SmsVaultContext,provider:SmsGatewayProvider):URL{
  const raw=ctx.approvedEndpoints[provider];
  if(!raw)throw new Error("Unapproved SMS endpoint");
  const url=new URL(raw);
  if(url.protocol!=="https:"||url.username||url.password||url.hash||url.search||url.port&&url.port!=="443"||
     !url.hostname.includes(".")||/^[\d.]+$/.test(url.hostname)||/\.(localhost|local|internal|test|invalid)$/.test(url.hostname))
    throw new Error("Invalid SMS endpoint");
  return url;
}
function requiredSmsField(c:SmsGatewayCredentials,key:string):string{
  const value=c[key];
  if(!value||!value.trim())throw new Error("Missing SMS gateway field");
  return value;
}
function smsBasic(user:string,secret:string){return "Basic "+btoa(user+":"+secret);}
/** Native adapters are candidate contracts until provider acceptance tests pass.
 * Regional/QR/SIM presets intentionally use a tenant-approved normalized HTTPS
 * relay, not guessed proprietary APIs. No automatic failover after uncertain I/O.
 */
function makeSmsGatewayRequest(ctx:SmsVaultContext,provider:SmsGatewayProvider,c:SmsGatewayCredentials,to:string,message:string){
  const url=approvedSmsEndpoint(ctx,provider);
  const headers=new Headers({"Content-Type":"application/json","Accept":"application/json"});
  let body:string;
  switch(SMS_GATEWAY_PRESETS[provider]){
    case "twilio":
      headers.set("Authorization",smsBasic(requiredSmsField(c,"accountSid"),requiredSmsField(c,"apiKey")));
      headers.set("Content-Type","application/x-www-form-urlencoded");
      body=new URLSearchParams({To:"+"+to,From:requiredSmsField(c,"senderId"),Body:message}).toString();break;
    case "vonage":
      body=JSON.stringify({api_key:requiredSmsField(c,"apiKey"),api_secret:requiredSmsField(c,"apiSecret"),from:requiredSmsField(c,"senderId"),to,text:message});break;
    case "infobip":
      headers.set("Authorization","App "+requiredSmsField(c,"apiKey"));
      body=JSON.stringify({messages:[{from:requiredSmsField(c,"senderId"),destinations:[{to}],text:message}]});break;
    case "meta":
      headers.set("Authorization","Bearer "+requiredSmsField(c,"apiKey"));
      body=JSON.stringify({messaging_product:"whatsapp",to,type:"text",text:{body:message}});break;
    case "telegram":
      // Telegram authenticates via token in its path. Append only to the
      // approved base endpoint; never accept a URL from the credential object.
      if(!/^[0-9]+:[A-Za-z0-9_-]+$/.test(requiredSmsField(c,"apiKey")))throw new Error("Invalid bot token");
      url.pathname=url.pathname.replace(/\/$/,"")+"/bot"+c.apiKey+"/sendMessage";
      body=JSON.stringify({chat_id:requiredSmsField(c,"chatId"),text:message});break;
    case "viber":
      headers.set("X-Viber-Auth-Token",requiredSmsField(c,"apiKey"));
      body=JSON.stringify({receiver:requiredSmsField(c,"receiverId"),type:"text",sender:{name:requiredSmsField(c,"senderId")},text:message});break;
    case "relay":
      headers.set("Authorization","Bearer "+requiredSmsField(c,"apiKey"));
      body=JSON.stringify({provider,to,message,sender:requiredSmsField(c,"senderId")});break;
  }
  return {url,init:{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(10_000)} satisfies RequestInit};
}
function smsProviderAccepted(provider:SmsGatewayProvider,value:unknown):boolean{
  if(!value||typeof value!=="object")return false;
  const v=value as Record<string,unknown>;
  const first=Array.isArray(v.messages)?v.messages[0]:null;
  switch(SMS_GATEWAY_PRESETS[provider]){
    case "twilio":return typeof v.sid==="string"&&["accepted","queued","sending","sent"].includes(String(v.status));
    case "vonage":return Boolean(first&&typeof first==="object"&&first.status==="0"&&typeof first["message-id"]==="string");
    case "infobip":return Boolean(first&&typeof first==="object"&&typeof first.messageId==="string"&&first.status&&[1,3].includes(Number(first.status.groupId)));
    case "meta":return Boolean(first&&typeof first==="object"&&typeof first.id==="string");
    case "telegram":return v.ok===true;
    case "viber":return v.status===0&&v.message_token!=null;
    case "relay":return v.accepted===true&&typeof v.message_id==="string"&&v.message_id.length>0;
  }
}
/** Explicit server-side opt-in to a selected encrypted gateway.
 * Existing sendSms callers retain their legacy contract until securely wired.
 * The trusted caller owns recipient authorization and idempotency.
 */
export async function sendSmsViaVault(ctx:SmsVaultContext,provider:SmsGatewayProvider,phone:string,message:string):Promise<SmsResult>{
  if(!await isSmsModuleEnabled(ctx.db))return SMS_DISABLED_RESULT;
  let to=String(phone||"").replace(/\D/g,"");
  if(/^01[3-9]\d{8}$/.test(to))to="88"+to;
  if(!/^[1-9]\d{7,14}$/.test(to)||!message.trim()||message.length>640)return {success:false,error:"Invalid SMS recipient or message"};
  try{
    if(provider==="telegram_bot"||provider==="viber")return {success:false,error:"Verified recipient mapping required"};
    const credentials=await openSmsGatewayCredentials(ctx,provider);
    const request=makeSmsGatewayRequest(ctx,provider,credentials,to,message);
    if(!await isSmsModuleEnabled(ctx.db))return SMS_DISABLED_RESULT;
    const response=await fetch(request.url.href,request.init);
    if(!response.ok)return {success:false,error:"Gateway HTTP "+response.status};
    const data:unknown=await response.json();
    return smsProviderAccepted(provider,data)?{success:true}:{success:false,error:"Gateway acceptance unconfirmed"};
  }catch{return {success:false,error:"Gateway configuration or delivery unconfirmed"};}
}


/** Server-only reveal primitive. The HTTP caller MUST authenticate the admin,
 * verify the current password, enforce tenant scope and rate-limit attempts
 * before invoking this helper. Audit storage failure prevents disclosure.
 * Never use this helper in a loader, log, or cached response.
 */
export async function revealSmsGatewayCredentials(
  ctx:SmsVaultContext,provider:SmsGatewayProvider,staffId:number
):Promise<SmsGatewayCredentials>{
  if(!Number.isSafeInteger(staffId)||staffId<1)throw new Error("Invalid audit actor");
  const credentials=await openSmsGatewayCredentials(ctx,provider);
  const audit=await ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)")
    .bind(JSON.stringify({action:"gateway_vault_revealed",tenant:ctx.tenantId,provider}),staffId).run();
  if(!audit.success||Number(audit.meta.changes)!==1)throw new Error("SMS reveal audit unavailable");
  return credentials;
}

export type ReceiptBot="meta_whatsapp_cloud"|"telegram_bot";
export async function saveBotCredentials(ctx:SmsVaultContext,provider:ReceiptBot,updates:SmsGatewayCredentials,staffId:number){
 const previous=await readSmsVaultEnvelope(ctx,provider)?await openSmsGatewayCredentials(ctx,provider):{};
 await saveSmsGatewayCredentials(ctx,provider,{...previous,...updates},staffId);
}
export async function verifyBotEnvelope(ctx:SmsVaultContext,provider:ReceiptBot,headers:Headers,raw:Uint8Array,challengeToken?:string){
 const c=await openSmsGatewayCredentials(ctx,provider);
 const equal=async(a:string,b:string)=>{
  if(!a||!b||a.length>512||b.length>512)return false;
  const bytes=new TextEncoder(),key=await crypto.subtle.importKey("raw",bytes.encode(b),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
  const sig=await crypto.subtle.sign("HMAC",key,bytes.encode("verify-webhook"));
  const other=await crypto.subtle.importKey("raw",bytes.encode(a),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  return crypto.subtle.verify("HMAC",other,sig,bytes.encode("verify-webhook"));
 };
 if(challengeToken!==undefined)return provider==="meta_whatsapp_cloud"&&await equal(challengeToken,c.verifyToken||"")?"challenge":null;
 if(provider==="telegram_bot")return await equal(headers.get("X-Telegram-Bot-Api-Secret-Token")||"",c.webhookSecret||"")?"telegram":null;
 const sig=headers.get("X-Hub-Signature-256")?.match(/^sha256=([a-f0-9]{64})$/i)?.[1];
 if(!sig||!c.appSecret||!/^\d{4,30}$/.test(c.phoneNumberId||""))return null;
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(c.appSecret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
 return await crypto.subtle.verify("HMAC",key,Uint8Array.from(sig.match(/../g)!,v=>parseInt(v,16)),new Uint8Array(raw))?c.phoneNumberId:null;
}
export async function deliverBotMessage(ctx:SmsVaultContext,provider:ReceiptBot,customer:number,recipient:string,message:string,receipt?:{amount:string;reference:string}){
 const binding=await ctx.db.prepare("SELECT last_contact_ms FROM bot_subscriptions WHERE tenant_id=? AND provider=? AND customer_id=? AND recipient=?").bind(ctx.tenantId,provider,customer,recipient).first<{last_contact_ms:number}>();
 if(!binding||!await isSmsModuleEnabled(ctx.db))return false;
 const c=await openSmsGatewayCredentials(ctx,provider);
 const request=makeSmsGatewayRequest(ctx,provider,{...c,chatId:recipient},recipient,message);
 if(provider==="meta_whatsapp_cloud"&&Date.now()-binding.last_contact_ms>=24*3600000){
  if(!receipt||!/^[a-z0-9_]{1,128}$/.test(c.receiptTemplate||"")||!/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(c.templateLanguage||""))return false;
  request.init.body=JSON.stringify({messaging_product:"whatsapp",to:recipient,type:"template",template:{name:c.receiptTemplate,language:{code:c.templateLanguage},components:[{type:"body",parameters:[{type:"text",text:receipt.amount},{type:"text",text:receipt.reference}]}]}});
 }
 const resp=await fetch(request.url,{...request.init,redirect:"error",signal:AbortSignal.timeout(8000)});
 return resp.ok&&smsProviderAccepted(provider,await resp.json());
}
