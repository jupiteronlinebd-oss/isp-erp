export interface SmsConfig { apiUrl: string; apiKey: string; senderId: string; }
export async function getSmsConfig(db: D1Database): Promise<SmsConfig | null> {
  const { results } = await db.prepare("SELECT key, value FROM settings WHERE key LIKE 'sms_%'").all<{key:string;value:string}>();
  if (!results.length) return null;
  const cfg: Record<string,string> = {};
  for (const r of results) cfg[r.key] = r.value;
  return { apiUrl: cfg.sms_api_url||"", apiKey: cfg.sms_api_key||"", senderId: cfg.sms_sender_id||"ISP" };
}
export async function sendSms(db: D1Database, phone: string, message: string, request: typeof fetch=fetch): Promise<{success:boolean;error?:string}> {
  const phoneDigits = String(phone || "").replace(/\D/g, "");
  const maskedPhone = phoneDigits ? "***" + phoneDigits.slice(-4) : "[invalid]";
  const log=async(level:string,detail:string)=>{
    // An audit write failure cannot change a known provider outcome or trigger another send.
    try{await db.prepare("INSERT INTO system_logs (level, category, message) VALUES (?,'system',?)").bind(level,detail+maskedPhone).run();}catch{/* Never expose provider or database error details. */}
  };
  const config = await getSmsConfig(db);
  let endpoint:URL;
  try{
    endpoint=new URL(config?.apiUrl||"");
    if(endpoint.protocol!=="https:"||endpoint.username||endpoint.password||endpoint.hash)throw Error("unsafe endpoint");
  }catch{
    await log("warning","SMS not sent (no secure gateway): ");
    return {success:false,error:"SMS gateway not configured securely"};
  }
  try {
    const response = await request(endpoint.toString(), { method: "POST", redirect:"error", signal:AbortSignal.timeout(12000), headers: {"Content-Type":"application/json","Authorization":"Bearer "+config!.apiKey}, body: JSON.stringify({to:phone,message,sender:config!.senderId}) });
    if (!response.ok) {
      await log("error","SMS failed: ");
      return {success:false,error:response.status>=400&&response.status<500&&response.status!==408?"HTTP "+response.status:"SMS delivery uncertain; do not retry"};
    }
    await log("info","SMS sent: ");
    return {success:true};
  } catch { await log("warning","SMS outcome uncertain: "); return {success:false,error:"SMS delivery uncertain; do not retry"}; }
}
export async function notifySuspension(db: D1Database, name: string, phone: string) { return sendSms(db, phone, "Dear "+name+", your connection has been suspended due to unpaid bill. - ISP ERP"); }
export async function notifyPaymentConfirm(db: D1Database, name: string, phone: string, amount: number, inv: string) { return sendSms(db, phone, "Dear "+name+", payment of BDT "+amount+" received for "+inv+". Thank you! - ISP ERP"); }
