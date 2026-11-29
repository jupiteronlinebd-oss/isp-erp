export interface SmsConfig { apiUrl: string; apiKey: string; senderId: string; }

export const SMS_MODULE_SETTING = "sms_module_enabled";
export const SMS_DISABLED_RESULT = { success: false, skipped: true, error: "SMS module is disabled" } as const;
type SmsResult = { success: boolean; skipped?: boolean; error?: string };

/** Settings are installation-scoped; only the explicit persisted value 1 enables delivery. */
export async function isSmsModuleEnabled(db: D1Database): Promise<boolean> {
  try {
    const config = await db.prepare("SELECT value FROM settings WHERE key=?").bind(SMS_MODULE_SETTING).first<{value:string|null}>();
    return config?.value === "1";
  } catch {
    return false;
  }
}

export async function getSmsConfig(db: D1Database): Promise<SmsConfig | null> {
  try {
    // Read the switch and API configuration as a single snapshot to avoid partial configuration.
    const { results } = await db.prepare("SELECT key, value FROM settings WHERE key IN ('sms_module_enabled','sms_api_url','sms_api_key','sms_sender_id')").all<{key:string;value:string|null}>();
    const cfg = Object.fromEntries((results || []).map(r => [r.key,r.value]));
    if (cfg[SMS_MODULE_SETTING] !== "1" || !cfg.sms_api_url || !cfg.sms_api_key || !cfg.sms_sender_id) return null;
    const url = new URL(cfg.sms_api_url);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    return { apiUrl: url.href, apiKey: cfg.sms_api_key, senderId: cfg.sms_sender_id };
  } catch {
    return null;
  }
}

export async function sendSms(db: D1Database, phone: string, message: string): Promise<SmsResult> {
  if (!await isSmsModuleEnabled(db)) return SMS_DISABLED_RESULT;
  const config = await getSmsConfig(db);
  if (!config) return await isSmsModuleEnabled(db) ? { success: false, error: "SMS gateway not configured" } : SMS_DISABLED_RESULT;
  let phoneDigits = String(phone || "").replace(/\D/g, "");
  if (/^01[3-9]\d{8}$/.test(phoneDigits)) phoneDigits = "88" + phoneDigits;
  if (!/^[1-9]\d{7,14}$/.test(phoneDigits) || !message.trim() || message.length > 640)
    return {success:false,error:"Invalid SMS recipient or message"};

  // Final fail-closed read before external I/O. Disable cannot recall a provider request already in flight.
  if (!await isSmsModuleEnabled(db)) return SMS_DISABLED_RESULT;
  let outcome:SmsResult;
  try {
    const response = await fetch(config.apiUrl, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: {"Content-Type":"application/json","Authorization":"Bearer "+config.apiKey},
      body: JSON.stringify({to:phoneDigits,message,sender:config.senderId}),
    });
    outcome = response.ok ? {success:true} : {success:false,error:"HTTP "+response.status};
  } catch {
    outcome = {success:false,error:"SMS gateway request failed"};
  }
  // Never put provider responses, full phone numbers, credentials or message content in logs.
  try {
    await db.prepare("INSERT INTO system_logs (level, category, message) VALUES (?,'system',?)")
      .bind(outcome.success?"info":"warning",(outcome.success?"SMS submitted: ":"SMS failed: ")+"***"+phoneDigits.slice(-4)).run();
  } catch {/* A successful provider submission must not become a failed/retryable send because audit storage failed. */}
  return outcome;
}
export async function notifySuspension(db: D1Database, name: string, phone: string) { return sendSms(db, phone, "Dear "+name+", your connection has been suspended due to unpaid bill."); }
export async function notifyPaymentConfirm(db: D1Database, name: string, phone: string, amount: number, inv: string) { return sendSms(db, phone, "Dear "+name+", payment of BDT "+amount+" received for "+inv+". Thank you!"); }


/** Outbound messaging only. MFS receipt listeners never use this vault.
 * The caller must supply the verified installation identity and secret from
 * trusted server bindings, not request data. This API is not an HTTP endpoint.
 * Provider endpoints must be independently approved by deployment configuration.
 */
export const SMS_GATEWAY_PRESETS = {
  ssl_wireless:"relay", bulksmsbd:"relay", greenweb:"relay", elitbuzz:"relay",
  mimsms:"relay", alpha_sms:"relay", adn_digital:"relay", custom_bd_http:"relay",
  twilio:"twilio", vonage:"vonage", infobip:"infobip", meta_whatsapp_cloud:"meta",
  whatsapp_qr_api:"relay", telegram_bot:"telegram", viber:"viber", android_sim_gateway:"relay"
} as const;
export type SmsGatewayProvider=keyof typeof SMS_GATEWAY_PRESETS;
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
  const {encryptMerchant}=await import("./payment-merchant-vault.server");
  const envelope=await encryptMerchant(credentials,ctx.rootSecret,[scope.provider,scope.branch_id,scope.pop_id,scope.environment,scope.account_name]);
  await ctx.db.batch([
    ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key,JSON.stringify(envelope)),
    ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"gateway_vault_saved",tenant:ctx.tenantId,provider}),staffId)
  ]);
}
async function openSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<SmsGatewayCredentials>{
  const envelope=await readSmsVaultEnvelope(ctx,provider);
  if(!envelope)throw new Error("SMS gateway not configured");
  const {decryptMerchant}=await import("./payment-merchant-vault.server");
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

export type SmsTemplateResult={
  message:string;
  characterCount:number;
  encoding:"GSM-7"|"UCS-2";
  encodedUnits:number;
  parts:number;
};

/** Render literal {{variable_name}} chips once; never evaluate code or recurse.
 * Count GSM 03.38 extension characters as two septets and Unicode as UTF-16
 * units (including surrogate pairs). Provider-specific segmentation may differ.
 */
export function renderSmsTemplate(template:string,variables:Readonly<Record<string,string|number>>):SmsTemplateResult{
  if(typeof template!=="string"||template.length>4096)throw new Error("Invalid SMS template");
  const message=template.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]{0,63})\s*\}\}/g,(_match,key:string)=>{
    if(!Object.prototype.hasOwnProperty.call(variables,key))throw new Error("Missing SMS template variable: "+key);
    const value=variables[key];
    if(typeof value!=="string"&&(typeof value!=="number"||!Number.isFinite(value)))throw new Error("Invalid SMS template variable");
    if(String(value).length>4096)throw new Error("SMS template variable too long");
    return String(value);
  });
  if(message.length>4096||/[\u0000-\u0009\u000b\u000c\u000e-\u001f]/.test(message))throw new Error("Invalid rendered SMS template");
  const basic=new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
  const extension=new Set(Array.from("^{}\\[~]|€"));
  let septets=0,gsm=true;
  for(const char of message){
    if(basic.has(char))septets++;
    else if(extension.has(char))septets+=2;
    else{gsm=false;break;}
  }
  const encodedUnits=gsm?septets:message.length;
  const single=gsm?160:70,multipart=gsm?153:67;
  // An extension escape or Unicode surrogate pair cannot straddle segments.
  let parts=encodedUnits===0?0:1;
  if(encodedUnits>single){
    let used=0;
    for(const char of message){
      const units=gsm?(extension.has(char)?2:1):char.length;
      if(used+units>multipart){parts++;used=0;}
      used+=units;
    }
  }
  return {message,characterCount:Array.from(message).length,encoding:gsm?"GSM-7":"UCS-2",encodedUnits,parts};
}
