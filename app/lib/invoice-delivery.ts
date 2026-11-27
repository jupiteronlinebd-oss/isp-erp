type Channel = "sms" | "email" | "whatsapp";
type Stored = { status?: string; reason?: string; providerCode?:number };
type View = { label: string; reason?: string; providerCode?:number };
const safeReasons: Record<string, string> = {
  no_consent:"Customer has not opted in to WhatsApp",
  provider_template:"Provider rejected the WhatsApp template or recipient",
  delivery_failed:"WhatsApp reported that the message was not delivered",
  before_activation:"Invoice was created before WhatsApp activation",
  expired:"The sending window has expired",
  missing_phone:"Customer phone is missing or invalid",
  missing_email:"Customer email is missing or invalid",
  unavailable_invoice:"Invoice or customer is no longer eligible",
  provider_setup:"Messaging provider is not configured",
  provider_auth:"Provider rejected authentication or permissions",
  provider_rejected:"Provider rejected the request",
  provider_limit:"Provider rate limit reached",
  uncertain:"Connection failed or provider outcome could not be verified",
  disabled:"Automatic sending is off for this channel",
};
export function invoiceDeliveryView(channel: Channel, raw: string | null, autoEnabled: boolean|null, hasContact: boolean, providerConfigured: boolean): View {
  let row:Stored|null = null;
  if(raw)try {
    const value=JSON.parse(raw);
    if(value && typeof value==="object")row=value;
  }catch{/* Invalid historical records are not exposed. */}
  if(!row?.status){
    if(!hasContact)return {label:"Not queued",reason:safeReasons[channel==="email"?"missing_email":"missing_phone"]};
    return {label:"Not queued",reason:autoEnabled===false?"Automatic sending is currently off":!providerConfigured?safeReasons.provider_setup:"No dispatch was recorded for this invoice"};
  }
  if(row.status==="read")return {label:"Read"};
  if(row.status==="delivered")return {label:"Delivered"};
  if(row.status==="sent")return {label:"Accepted by provider"};
  if(row.status==="queued")return {label:"Queued",...(!providerConfigured?{reason:safeReasons.provider_setup}:{})};
  if(row.status==="sending")return {label:"Sending"};
  const rawReason=typeof row.reason==="string"?row.reason.toLowerCase():"";
  const code=Object.hasOwn(safeReasons,rawReason)?rawReason
    : /(?:no gateway|not configured)/.test(rawReason)?"provider_setup"
    : /(?:email|phone) missing/.test(rawReason)?(channel==="email"?"missing_email":"missing_phone")
    : /(?:http|provider) (?:401|403)\b/.test(rawReason)?"provider_auth"
    : /(?:http|provider) 429\b/.test(rawReason)?"provider_limit"
    : /(?:timeout|timed out|network|fetch failed|unavailable)/.test(rawReason)?"uncertain"
    : row.status==="not_configured"?"provider_setup"
    : row.status==="unknown"?"uncertain":"provider_rejected";
  const label=row.status==="skipped"?"Not sent":row.status==="not_configured"?"Not configured":row.status==="unknown"?"Unconfirmed":row.status==="failed"?"Failed":"Not sent";
  const providerCode=channel==="whatsapp"&&Number.isSafeInteger(row.providerCode)&&Number(row.providerCode)>0&&Number(row.providerCode)<=999999999?row.providerCode:undefined;
  return {label,reason:safeReasons[code],...(providerCode?{providerCode}:{})};
}

export const invoiceDeliveryBangla: Record<string,string> = {
  "Read":"পড়া হয়েছে",
  "Delivered":"গ্রাহকের কাছে পৌঁছেছে",
  "Customer has not opted in to WhatsApp":"গ্রাহকের WhatsApp সম্মতি নেই",
  "Provider rejected the WhatsApp template or recipient":"WhatsApp টেমপ্লেট বা নম্বর গ্রহণ করেনি",
  "WhatsApp reported that the message was not delivered":"WhatsApp জানিয়েছে, মেসেজ পৌঁছায়নি",
  "Invoice was created before WhatsApp activation":"WhatsApp চালুর আগে ইনভয়েস তৈরি হয়েছিল",
  "The sending window has expired":"পাঠানোর সময়সীমা শেষ",
  "Not queued":"পাঠানোর জন্য যোগ হয়নি",
  "Accepted by provider":"পাঠানোর সেবা গ্রহণ করেছে",
  "Queued":"পাঠানোর অপেক্ষায়",
  "Sending":"পাঠানো হচ্ছে",
  "Not sent":"পাঠানো হয়নি",
  "Not configured":"সংযোগ সেট করা নেই",
  "Unconfirmed":"নিশ্চিত নয়",
  "Failed":"পাঠানো ব্যর্থ",
  "Customer phone is missing or invalid":"গ্রাহকের ফোন নম্বর নেই বা ভুল",
  "Customer email is missing or invalid":"গ্রাহকের ইমেইল নেই বা ভুল",
  "Automatic sending is currently off":"অটো পাঠানো বর্তমানে বন্ধ",
  "No dispatch was recorded for this invoice":"এই ইনভয়েস পাঠানোর রেকর্ড নেই",
  "Messaging provider is not configured":"পাঠানোর সেবা সংযুক্ত নয়",
  "Provider rejected authentication or permissions":"পাঠানোর সেবায় প্রবেশের অনুমতি পাওয়া যায়নি",
  "Provider rejected the request":"পাঠানোর সেবা অনুরোধ গ্রহণ করেনি",
  "Provider rate limit reached":"পাঠানোর সেবার সীমা পেরিয়েছে",
  "Connection failed or provider outcome could not be verified":"সংযোগ ব্যর্থ বা পাঠানো নিশ্চিত করা যায়নি",
};

/** Only the authenticated customer portal goes in automated messages. */
export function monthlyInvoicePortalUrl(configured?:string):string {
  try {
    const url=new URL(configured?.trim()||"https://erp.jupiterbd.net");
    if(url.protocol==="https:"&&!url.username&&!url.password)
      return new URL("/client/login",url).toString();
  } catch {/* A malformed optional setting uses the known ERP login. */}
  return "https://erp.jupiterbd.net/client/login";
}

/** The same invoice-only settlement arithmetic as the printed invoice.
 * paidMinor/discountMinor are completed entries rounded individually to poisha. */
export type InvoiceNoticeFinance = {
  status?: string; period?: string|null; amount: number;
  paidMinor?: number; discountMinor?: number; dueDate: string|null;
};
export function invoiceNoticeDetails(invoice:InvoiceNoticeFinance) {
  const amount=Math.round((Number(invoice.amount)||0)*100);
  const paid=Number(invoice.paidMinor)||0, discount=Number(invoice.discountMinor)||0;
  const status=invoice.status==="paid"?"Paid":invoice.status==="partial"?"Partial":invoice.status==="overdue"?"Overdue":"Due";
  const due=status==="Paid"?0:Math.max(0,amount-paid-discount);
  const bdt=(minor:number)=>"BDT "+(minor/100).toFixed(2);
  const lines=[
    "Status: "+status,
    ...(invoice.period?["Bill month: "+invoice.period]:[]),
    "Invoice amount: "+bdt(amount),
    "Paid: "+bdt(paid),
    ...(discount>0?["Discount: "+bdt(discount)]:[]),
    "Balance due: "+bdt(due),
    ...(status==="Paid"?["No payment required."]:due>0&&invoice.dueDate?["Due date: "+invoice.dueDate]:[]),
  ];
  return {status,lines};
}
