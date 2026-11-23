import { Form, useActionData, useNavigation } from "react-router";
import type { ActionFunctionArgs } from "react-router";
import { digestHex, isSameOrigin } from "../lib/auth.server";
import { useUiLanguage } from "../lib/use-ui-language";
import "../styles/staff-entry.css";

const details = "Client portal registration requested";
export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") throw new Response(null, {status:405});
  if (!isSameOrigin(request)) throw new Response(null, {status:403});
  if (Number(request.headers.get("Content-Length") || 0) > 4096 ||
      !request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")) {
    return {result:"invalid"};
  }
  const reader = request.body?.getReader();
  if (!reader) return {result:"invalid"};
  const decoder = new TextDecoder();
  let size = 0, text = "";
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4096) { await reader.cancel(); return {result:"invalid"}; }
    text += decoder.decode(value,{stream:true});
  }
  const data = new URLSearchParams(text + decoder.decode());
  const code = (data.get("code") || "").trim();
  const mobile = (data.get("mobile") || "").trim().replace(/[ ()-]/g,"").replace(/^(?:\+?88|0088)(01)/,"$1");
  if (!code || code.length > 60 || !/^01[3-9]\d{8}$/.test(mobile)) return {result:"invalid"};
  const { DB, CACHE } = context.cloudflare.env as Env;
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const key = "portal:registration:" + await digestHex(ip);
  const attempts = Number(await CACHE.get(key) || 0);
  if (attempts >= 12) return {result:"limited"};
  await CACHE.put(key,String(attempts+1),{expirationTtl:900});
  const phones=[mobile,"88"+mobile,"+88"+mobile,"0088"+mobile];
  const normalize=(column:string)=>`replace(replace(replace(replace(trim(${column}),' ',''),'-',''),'(',''),')','')`;
  await DB.prepare(`INSERT INTO customer_change_requests(request_number,customer_id,request_type,current_package_id,details)
    SELECT ?,c.id,'service_change',c.package_id,? FROM customers c
    WHERE c.archived_at IS NULL AND c.status='active' AND lower(trim(c.client_code))=lower(?)
    AND (${normalize("c.mobile_number")} IN (?,?,?,?) OR ${normalize("c.phone")} IN (?,?,?,?))
    AND NOT EXISTS(SELECT 1 FROM customer_change_requests r WHERE r.customer_id=c.id AND r.status='pending' AND r.details=?)`)
    .bind("REG-"+crypto.randomUUID(),details,code,...phones,...phones,details).run();
  return {result:"received"};
}
export default function ClientRegister() {
  const { language,toggle } = useUiLanguage();
  const bn=language==="bn";
  const result=useActionData<typeof action>()?.result;
  const busy=useNavigation().state!=="idle";
  return <main className="entry-public"><nav className="entry-nav"><a href="/login">{bn?"স্টাফ লগইন":"Staff sign in"}</a><a href="/client/login">{bn?"ক্লায়েন্ট লগইন":"Client sign in"}</a><button className="entry-back" onClick={toggle}>{bn?"English":"বাংলা"}</button></nav>
    <div className="entry-center"><section className="entry-card" data-erp-style="client-registration">
      <h1>{bn?"ক্লায়েন্ট রেজিস্ট্রেশন":"Client registration"}</h1>
      {result==="received"?<p role="status">{bn?"তথ্য মিললে আমাদের টিম আপনার পোর্টাল অ্যাক্সেসের আবেদন পর্যালোচনা করবে।":"If your details match, our team will review your request for portal access."}</p>:
      <Form method="post"><p className="entry-note">{bn?"আপনার বিদ্যমান সংযোগের গ্রাহক কোড ও নিবন্ধিত মোবাইল নম্বর দিন।":"Enter the customer code and registered mobile number for your existing connection."}</p>
        <label htmlFor="reg-code">{bn?"গ্রাহক কোড":"Customer code"}</label><input id="reg-code" name="code" required maxLength={60} autoComplete="username"/>
        <label htmlFor="reg-mobile">{bn?"নিবন্ধিত মোবাইল নম্বর":"Registered mobile number"}</label><input id="reg-mobile" name="mobile" type="tel" required maxLength={24} autoComplete="tel"/>
        {result&&<p className="entry-message error" role="alert">{result==="limited"?(bn?"১৫ মিনিট পরে আবার চেষ্টা করুন।":"Please try again in 15 minutes."):(bn?"গ্রাহক কোড ও মোবাইল নম্বর যাচাই করুন।":"Check the customer code and mobile number.")}</p>}
        <button className="entry-submit" disabled={busy}>{bn?"আবেদন পাঠান":"Request portal access"}</button>
      </Form>}
    </section></div></main>;
}
