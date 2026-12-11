export interface SmsConfig { apiUrl: string; apiKey: string; senderId: string; }

// Rejection sampling avoids modulo bias while retaining the existing OTP widths.
// Fail closed if the random source fails; never substitute Math.random.
export function generateSmsOtp(digits:4|6):string{
  if(digits!==4&&digits!==6)throw Error("Unsupported OTP width");
  const size=10**digits;
  const range=0x100000000;
  const cutoff=range-(range%size);
  const sample=new Uint32Array(1);
  for(let i=0;i<32;i++){
    crypto.getRandomValues(sample);
    if(sample[0]<cutoff)return String(sample[0]%size).padStart(digits,"0");
  }
  throw Error("OTP random source unavailable");
}

// Strict BD contact parser shared by customer SMS and onboarding OTP.
// The OTP path alone retains its existing bare national-number compatibility.
export function normalizeSmsBangladeshMobile(value:unknown,allowBareNational=false):string|null{
  if(typeof value!=="string"||/[\u0000-\u001f\u007f]/.test(value))return null;
  const raw=value.trim();
  if(!/^\+?[0-9 ().-]+$/.test(raw))return null;
  let digits=raw.replace(/\D/g,"");
  if(raw.startsWith("+")&&!digits.startsWith("880"))return null;
  if(/^01[3-9]\d{8}$/.test(digits))digits="88"+digits;
  else if(allowBareNational&&/^1[3-9]\d{8}$/.test(digits))digits="880"+digits;
  return /^8801[3-9]\d{8}$/.test(digits)?digits:null;
}

/** Shared outbound message validation; reject control characters and non-string input. */
export function isValidSmsMessage(value:unknown):value is string{
  return typeof value==="string"&&!!value.trim()&&value.length<=640&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

/** Legacy transport accepts formatted international numbers, not arbitrary text. */
export function normalizeLegacySmsRecipient(value:unknown):string|null{
  if(typeof value!=="string"||/[\u0000-\u001f\u007f]/.test(value))return null;
  const raw=value.trim();
  if(!/^\+?[0-9 ().-]+$/.test(raw))return null;
  let digits=raw.replace(/\D/g,"");
  if(!raw.startsWith("+")&&/^01[3-9]\d{8}$/.test(digits))digits="88"+digits;
  return /^[1-9]\d{7,14}$/.test(digits)?digits:null;
}

/** Legacy SMS and OTP tables are installation-scoped. Managed or ambiguous
 * bindings must stay dormant until issuance, consumption and gateways are tenant-scoped. */
export function allowsLegacySmsInstallation(env:{PAYMENT_POLICY_MODE?:unknown;PAYMENT_POLICY_TENANT_ID?:unknown;PAYMENT_POLICY_DB?:unknown}):boolean{
  return env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB;
}


// Keep legacy recovery lookup and rate-limit keys on the same phone aliases.
export function legacySmsRecoveryPhone(identity:unknown){
  if(typeof identity!=="string"||/[\u0000-\u001f\u007f]/.test(identity)||!/^\+?[0-9 ().-]+$/.test(identity.trim()))return null;
  const raw=identity.trim();
  const digits=raw.replace(/\D/g,"");
  const intl=normalizeLegacySmsRecipient(raw.startsWith("+")?raw:digits.startsWith("00")?"+"+digits.slice(2):digits);
  if(!intl)return null;
  const local=/^8801[3-9]\d{8}$/.test(intl)?"0"+intl.slice(3):intl;
  return {digits,local,intl,dial:"00"+intl};
}

/** Use the identical canonical recipient for lookup, quotas and outbound SMS. */
export function legacySmsRecoveryRecipient(value:unknown):string|null{
  return legacySmsRecoveryPhone(value)?.intl??null;
}

// Shared SQL predicate for lookup and the atomic mobile recovery claim.
export const LEGACY_SMS_STAFF_PHONE_MATCH = "replace(replace(replace(replace(replace(replace(phone,'+',''),' ',''),'-',''),'(',''),')',''),'.','') IN (?,?,?,?) AND is_active=1";

// Legacy staff recovery must never pick an arbitrary account for a shared phone.
// The caller must enforce allowsLegacySmsInstallation before this DB access.
export async function findUniqueLegacySmsStaff(db:D1Database,identity:string):Promise<{id:number;name:string;email:string|null;phone:string}|null>{
  const phone=legacySmsRecoveryPhone(identity);
  if(!phone)return null;
  const {digits,local,intl,dial}=phone;
  const staff=await db.prepare(`WITH matched AS (SELECT id,name,email,phone FROM staff WHERE ${LEGACY_SMS_STAFF_PHONE_MATCH} LIMIT 2) SELECT id,name,email,phone FROM matched WHERE (SELECT COUNT(*) FROM matched)=1`).bind(digits,local,intl,dial).first<{id:number;name:string;email:string|null;phone:string}>();
  return staff&&legacySmsRecoveryRecipient(staff.phone)===intl?staff:null;
}

// Call only after the installation fence; keys must be distinct, hashed and phase-scoped.
// Reserve both quotas in one write; denied requests consume neither quota.
export async function reserveLegacySmsRecoveryQuota(db:D1Database,keys:readonly [string,string],phase:"issue"|"complete"):Promise<boolean>{
  const window=phase==="issue"?"-15 minutes":"-5 minutes";
  const reserved=await db.prepare("INSERT INTO staff_password_reset_attempts(identity_hash) SELECT identity_hash FROM (SELECT ? AS identity_hash UNION ALL SELECT ?) WHERE (SELECT COUNT(*) FROM staff_password_reset_attempts WHERE identity_hash=? AND created_at>=datetime('now',?))<5 AND (SELECT COUNT(*) FROM staff_password_reset_attempts WHERE identity_hash=? AND created_at>=datetime('now',?))<20").bind(keys[0],keys[1],keys[0],window,keys[1],window).run();
  const changes=reserved?.meta?.changes;
  if(reserved?.success!==true||(changes!==0&&changes!==2))throw Error("Unexpected mobile recovery quota reservation");
  if(changes===0)return false;
  return true;
}

export const SMS_MODULE_SETTING = "sms_module_enabled";
export const SMS_DISABLED_RESULT = { success: false, skipped: true, error: "SMS module is disabled" } as const;
export type SmsResult = { success: boolean; skipped?: boolean; error?: string };

/** Settings are installation-scoped; only the explicit persisted value 1 enables delivery. */
export async function isSmsModuleEnabled(db: D1Database): Promise<boolean> {
  try {
    const config = await db.prepare("SELECT value FROM settings WHERE key=?").bind(SMS_MODULE_SETTING).first<{value:string|null}>();
    return config?.value === "1";
  } catch {
    return false;
  }
}

export function normalizeSmsGatewayUrl(value:unknown):string|null {
  if(typeof value!=="string"||!value.trim())return null;
  try{
    const url=new URL(value);
    return url.protocol==="https:"&&!url.username&&!url.password&&!url.hash?url.href:null;
  }catch{return null;}
}

/** Shared configuration fence for public mobile recovery UI and issuance. */
export function mobileRecoveryGatewayUrl(env:Parameters<typeof allowsLegacySmsInstallation>[0]&{SMS_GATEWAY_URL?:unknown;SMS_GATEWAY_TOKEN?:unknown}):string|null {
  if(!allowsLegacySmsInstallation(env)||typeof env.SMS_GATEWAY_TOKEN!=="string"||!env.SMS_GATEWAY_TOKEN.trim())return null;
  return normalizeSmsGatewayUrl(env.SMS_GATEWAY_URL);
}

export async function getSmsConfig(db: D1Database): Promise<SmsConfig | null> {
  try {
    // Read the switch and API configuration as a single snapshot to avoid partial configuration.
    const receipt = await db.prepare("SELECT key, value FROM settings WHERE key IN ('sms_module_enabled','sms_api_url','sms_api_key','sms_sender_id')").all<{key:string;value:string|null}>();
    // A failed or ambiguous read must never enable delivery, even if the
    // adapter returned cached rows. Require one value for each expected key.
    if (receipt?.success !== true || !Array.isArray(receipt.results) || receipt.results.length !== 4) return null;
    const expected = new Set([SMS_MODULE_SETTING,"sms_api_url","sms_api_key","sms_sender_id"]);
    for (const row of receipt.results) {
      if (!row || !expected.delete(row.key) || typeof row.value !== "string") return null;
    }
    if (expected.size !== 0) return null;
    const cfg = Object.fromEntries(receipt.results.map(r => [r.key,r.value]));
    if (cfg[SMS_MODULE_SETTING] !== "1" || !cfg.sms_api_url || !cfg.sms_api_key || !cfg.sms_sender_id) return null;
    const apiUrl = normalizeSmsGatewayUrl(cfg.sms_api_url);
    if (!apiUrl) return null;
    return { apiUrl, apiKey: cfg.sms_api_key, senderId: cfg.sms_sender_id };
  } catch {
    return null;
  }
}

export async function sendSms(db: D1Database, phone: string, message: string, notificationId?:string): Promise<SmsResult> {
  if (!await isSmsModuleEnabled(db)) return SMS_DISABLED_RESULT;
  const phoneDigits=normalizeLegacySmsRecipient(phone);
  if(!phoneDigits||!isValidSmsMessage(message))
    return {success:false,error:"Invalid SMS recipient or message"};
  if(notificationId!==undefined&&(typeof notificationId!=="string"||!/^[a-zA-Z0-9._:-]{1,128}$/.test(notificationId)))
    return {success:false,error:"Invalid notification identity"};
  const config = await getSmsConfig(db);
  if (!config) return await isSmsModuleEnabled(db) ? { success: false, error: "SMS gateway not configured" } : SMS_DISABLED_RESULT;

  // Re-read the switch and complete gateway configuration together. Do not
  // send to a retired endpoint or use replaced credentials/sender settings.
  // This last snapshot cannot recall an external request already in flight.
  const currentConfig = await getSmsConfig(db);
  if (!currentConfig) return await isSmsModuleEnabled(db) ? { success: false, error: "SMS gateway configuration unavailable" } : SMS_DISABLED_RESULT;
  if (currentConfig.apiUrl !== config.apiUrl || currentConfig.apiKey !== config.apiKey || currentConfig.senderId !== config.senderId)
    return { success: false, error: "SMS gateway configuration changed" };
  let outcome:SmsResult;
  try {
    const response = await fetch(config.apiUrl, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: {"Content-Type":"application/json","Authorization":"Bearer "+config.apiKey,...(notificationId?{"Idempotency-Key":notificationId}:{})},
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


// Client-safe provider identifiers; a preset is not evidence of provider acceptance.
export const SMS_GATEWAY_PRESETS = {
  ssl_wireless:"relay", bulksmsbd:"relay", greenweb:"relay", elitbuzz:"relay",
  mimsms:"relay", alpha_sms:"relay", adn_digital:"relay", custom_bd_http:"relay",
  twilio:"twilio", vonage:"vonage", infobip:"infobip", meta_whatsapp_cloud:"meta",
  whatsapp_qr_api:"relay", telegram_bot:"telegram", viber:"viber", android_sim_gateway:"relay"
} as const;
export type SmsGatewayProvider=keyof typeof SMS_GATEWAY_PRESETS;
/** Local credential form contract. Unmapped recipient adapters remain unavailable.
 * The canonical request builder independently validates the submitted fields.
 */
export function smsGatewayCredentialFields(provider:SmsGatewayProvider):readonly ("apiKey"|"apiSecret"|"senderId"|"accountSid")[]{
  switch(SMS_GATEWAY_PRESETS[provider]){
    case "twilio":return ["accountSid","apiKey","senderId"];
    case "vonage":return ["apiKey","apiSecret","senderId"];
    case "relay":
    case "infobip":return ["apiKey","senderId"];
    case "meta":return ["apiKey"];
    default:return [];
  }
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

// Resolve the same final message in bulk preflight and individual dispatch.
// Invalid rendered messages must not consume an idempotency claim or cause a
// partially submitted batch merely because a later customer's data is longer.
export function resolveCustomerSmsMessage(
  message:unknown,template:unknown,customer?:{name?:unknown;client_code?:unknown}
):string|null{
  let value=typeof message==="string"?message.trim():"";
  if(typeof template==="string"){
    if(!customer)return null;
    try{
      value=renderSmsTemplate(template,{customer_name:String(customer.name??""),customer_code:String(customer.client_code??"")}).message.trim();
    }catch{return null;}
  }
  return isValidSmsMessage(value)?value:null;
}
