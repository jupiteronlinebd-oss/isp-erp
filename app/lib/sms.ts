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
