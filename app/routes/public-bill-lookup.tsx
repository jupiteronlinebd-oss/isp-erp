import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  data, useLoaderData, type HeadersFunction, type LoaderFunctionArgs, type MetaFunction,
} from "react-router";
import { resolvePublicBillTenant } from "../lib/public-bill-lookup.server";
import { requestLanguage } from "../lib/language-preference";
import "../styles/public-bill-lookup.css";

const headersForLookup = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export const headers: HeadersFunction = () => headersForLookup;
export const meta: MetaFunction = () => [{ title: "Bill Lookup / বিল দেখুন" }];

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const tenant = await resolvePublicBillTenant(context.cloudflare.env as Env, request, params.tenantSlug ?? "");
  if (!tenant) throw new Response("Not found", { status: 404, headers: headersForLookup });
  // Render public branding only after host and slug resolve to the same tenant.
  return data({
    tenantSlug: tenant.slug,
    companyName: tenant.companyName,
    logoPath: safeLocalPath(tenant.logoPath),
    supportPhone: safeDial(tenant.supportPhone),
    language: requestLanguage(request.headers.get("Cookie")),
    auto: new URL(request.url).searchParams.get("auto") === "1",
  }, { headers: headersForLookup });
}

type Kind = "username" | "code" | "mobile";
type Bill = {
  customerName: string; customerCode: string; username: string | null; maskedMobile: string | null;
  packageName: string | null; speed: string | null; connectionStatus: string | null; expiryDate: string | null;
  monthlyBill: number | null; previousDue: number | null; discount: number | null; totalPayable: number | null;
  lastPaymentDate: string | null;
  paymentHistory: {count:number; totalPaid:number} | null;
};
type Result = { state: "idle" | "loading" | "verification" | "limited" | "error" } |
  { state: "verified"; bill: Bill; payPath: string | null };

// Do not allow external, scheme-relative, markup-like, or backslash-normalized URLs.
function safeLocalPath(value: unknown): string | null {
  return typeof value === "string" && /^\/(?!\/)/.test(value) &&
    !value.includes("\\") && !/[\u0000-\u0020\u007f]/.test(value) && !/%(?:00|0a|0d|2f|5c)/i.test(value)
    ? value : null;
}
function safeDial(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.replace(/[ ()-]/g, "");
  return /^\+?\d{5,20}$/.test(candidate) ? candidate : null;
}
function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
}
function displayText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 250) : null;
}
function displayMoney(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
function readResult(value: unknown): Result {
  const payload = asRecord(value);
  if (payload?.status === "verification_required") return {state:"verification"};
  const row = payload?.status === "verified" ? asRecord(payload.bill) : null;
  const customerName = displayText(row?.customerName);
  const customerCode = displayText(row?.customerCode);
  if (!row || !customerName || !customerCode) return {state:"error"};
  const mobile = displayText(row.maskedMobile);
  const history = asRecord(row.paymentHistory);
  const count = history?.count;
  const totalPaid = displayMoney(history?.totalPaid);
  // Additional rendering defense only. The server must never return the raw value.
  const maskedMobile = mobile && /^\+?\d{1,5}\*{3,8}\d{2,4}$/.test(mobile) ? mobile : null;
  return {
    state:"verified", payPath:safeLocalPath(payload?.payPath),
    bill:{
      customerName, customerCode, maskedMobile, username:displayText(row.username),
      packageName:displayText(row.packageName), speed:displayText(row.speed),
      connectionStatus:displayText(row.connectionStatus), expiryDate:displayText(row.expiryDate),
      monthlyBill:displayMoney(row.monthlyBill), previousDue:displayMoney(row.previousDue),
      discount:displayMoney(row.discount), totalPayable:displayMoney(row.totalPayable),
      lastPaymentDate:displayText(row.lastPaymentDate),
      paymentHistory:typeof count === "number" && Number.isSafeInteger(count) && count >= 0 && totalPaid !== null
        ? {count, totalPaid} : null,
    },
  };
}

export default function PublicBillLookup() {
  const data = useLoaderData<typeof loader>();
  return <Lookup key={data.tenantSlug} {...data} />;
}

function Lookup({ tenantSlug, companyName, logoPath, supportPhone, language, auto }: {
  tenantSlug: string; companyName: string; logoPath: string | null; supportPhone: string | null;
  language: string; auto: boolean;
}) {
  const bn = language === "bn";
  const t = (bangla: string, english: string) => bn ? bangla : english;
  const [kind, setKind] = useState<Kind>("code");
  const [identifier, setIdentifier] = useState("");
  const [result, setResult] = useState<Result>({state:"idle"});
  const pending = useRef<AbortController | null>(null);

  async function lookup(input: {kind: Kind; identifier: string} | {kind:"mine"}) {
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = abort;
    setResult({state:"loading"});
    try {
      const response = await fetch("/api/v1/public/" + encodeURIComponent(tenantSlug) + "/lookup-bill", {
        method:"POST", credentials:"same-origin", mode:"same-origin", cache:"no-store", redirect:"error",
        headers:{"Content-Type":"application/json","Accept":"application/json"},
        signal:abort.signal, body:JSON.stringify(input),
      });
      if (abort.signal.aborted) return;
      if (response.status === 429) setResult({state:"limited"});
      else if (response.status === 401 || response.status === 403) setResult({state:"verification"});
      else if (!response.ok) setResult({state:"error"});
      else {
        const payload: unknown = await response.json();
        if (!abort.signal.aborted) setResult(readResult(payload));
      }
    } catch {
      if (!abort.signal.aborted) setResult({state:"error"});
    }
  }

  useEffect(() => {
    // From a captive page, try an existing verified session only. Never infer an
    // account from the device, source IP, query string username, or redirect.
    if (auto) void lookup({kind:"mine"});
    // A browser back/forward restore must not keep an earlier verified bill on
    // screen after customer sign-out or after another person takes over a device.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      pending.current?.abort();
      setIdentifier("");
      if (auto) void lookup({kind:"mine"});
      else setResult({state:"idle"});
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      pending.current?.abort();
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [auto, tenantSlug]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = identifier.trim();
    if (value) void lookup({kind, identifier:value});
  }
  function clearResult() {
    pending.current?.abort();
    setResult({state:"idle"});
  }
  const bill = result.state === "verified" ? result.bill : null;
  const unavailable = t("পাওয়া যায়নি", "Not available");
  const money = (value: number | null) => value === null ? unavailable :
    new Intl.NumberFormat(bn ? "bn-BD" : "en-BD", {style:"currency",currency:"BDT",maximumFractionDigits:2}).format(value);
  const state = bill?.connectionStatus?.toLowerCase();
  const expired = state === "expired";
  const label = expired ? t("মেয়াদ শেষ", "Expired") :
    state === "active" ? t("সক্রিয়", "Active") : unavailable;

  return <main className="bill-lookup">
    <header className="bill-lookup__brand">
      {logoPath && <img src={logoPath} alt="" width={52} height={52}/>}
      <div><div className="bill-lookup__company">{companyName}</div>
        <h1>{t("ইন্টারনেট বিল দেখুন", "Internet bill lookup")}</h1></div>
      {supportPhone && <a className="bill-lookup__support" href={"tel:" + supportPhone}>
        {t("সহায়তা", "Support")} <bdi>{supportPhone}</bdi>
      </a>}
    </header>

    <section className="bill-lookup__panel" aria-labelledby="bill-search-title">
      <h2 id="bill-search-title">{t("অ্যাকাউন্ট খুঁজুন", "Find your account")}</h2>
      <p>{t("বিল দেখতে গ্রাহক অ্যাকাউন্টে সাইন ইন করতে হবে।",
        "Sign in to your customer account before viewing any bill details.")}</p>
      <form onSubmit={submit} className="bill-lookup__search" aria-busy={result.state==="loading"} autoComplete="off">
        <label htmlFor="bill-lookup-kind">{t("যা দিয়ে খুঁজবেন", "Search by")}
          <select id="bill-lookup-kind" value={kind} onChange={event => {
            setKind(event.target.value as Kind); setIdentifier(""); clearResult();
          }}>
            <option value="code">{t("ক্লায়েন্ট কোড", "Client Code")}</option>
            <option value="username">{t("ক্লায়েন্ট আইডি (PPPoE)", "Client ID (PPPoE)")}</option>
            <option value="mobile">{t("নিবন্ধিত মোবাইল", "Registered Mobile")}</option>
          </select>
        </label>
        <label htmlFor="bill-lookup-value">{t("মান লিখুন", "Enter identifier")}
          <input id="bill-lookup-value" value={identifier} onChange={event => {
            setIdentifier(event.target.value); clearResult();
          }} inputMode={kind==="mobile" ? "tel" : "text"} autoCapitalize="none" spellCheck={false}
          required maxLength={120}/>
        </label>
        <button className="bill-lookup__button" type="submit" disabled={!identifier.trim() || result.state==="loading"}>
          {t("খুঁজুন", "Look up")}
        </button>
      </form>
      <noscript><p>{t("এখানে বিল খুঁজতে জাভাস্ক্রিপ্ট চালু করুন অথবা গ্রাহক পোর্টালে সাইন ইন করুন।",
        "Enable JavaScript to use bill lookup or sign in to the customer portal.")}</p></noscript>
      {result.state === "idle" && <p className="bill-lookup__signin">
        <a href="/login">{t("গ্রাহক পোর্টালে সাইন ইন", "Sign in to the customer portal")}</a>
      </p>}
      <div role="status" aria-live="polite" aria-atomic="true">
        {result.state === "loading" && <p>{t("যাচাই হচ্ছে…", "Checking…")}</p>}
        {result.state === "verification" && <p>{t("বিল দেখতে গ্রাহক অ্যাকাউন্ট যাচাই করুন। সাইন ইন করে এই পেজে ফিরে আসুন।",
          "Verify your customer account to view a bill. Sign in, then return to this page.")}{" "}
          <a href="/login">{t("সাইন ইন", "Sign in")}</a></p>}
        {result.state === "limited" && <p>{t("অনেকবার চেষ্টা হয়েছে। পরে আবার চেষ্টা করুন।",
          "Too many attempts. Please try again later.")}</p>}
        {result.state === "error" && <p>{t("এখন বিল দেখা যাচ্ছে না। পরে আবার চেষ্টা করুন।",
          "Bill lookup is temporarily unavailable. Please try again later.")}</p>}
      </div>
    </section>

    {result.state === "verified" && bill && <section className="bill-lookup__panel" aria-labelledby="bill-details-title">
      <h2 id="bill-details-title">{t("বিলের বিবরণ", "Bill details")}</h2>
      {expired && <p className="bill-lookup__expired">{t("আপনার ইন্টারনেট বিলের মেয়াদ শেষ হয়ে গেছে",
        "Your Internet Bill is Due")}</p>}
      <dl className="bill-lookup__details">
        <Detail name={t("গ্রাহকের নাম", "Customer Name")} value={bill.customerName}/>
        <Detail name={t("ক্লায়েন্ট কোড", "Client Code")} value={bill.customerCode}/>
        <Detail name={t("ক্লায়েন্ট আইডি (PPPoE)", "Client ID (PPPoE)")} value={bill.username ?? unavailable}/>
        <Detail name={t("নিবন্ধিত মোবাইল", "Registered Mobile")} value={bill.maskedMobile ?? unavailable}
          note={bill.maskedMobile ? t("শুধু নিবন্ধিত গ্রাহক সম্পূর্ণ নম্বরটি জানেন।",
            "Only the registered owner knows the full number.") : undefined}/>
        <Detail name={t("প্যাকেজ", "Package")} value={bill.packageName ?? unavailable}/>
        <Detail name={t("গতি", "Speed")} value={bill.speed ?? unavailable}/>
        <Detail name={t("সংযোগের অবস্থা", "Connection Status")} value={label}/>
        <Detail name={t("মেয়াদ শেষের তারিখ", "Expiry Date")} value={bill.expiryDate ?? unavailable}/>
        <Detail name={t("মাসিক বিল", "Monthly Bill")} value={money(bill.monthlyBill)}/>
        <Detail name={t("আগের বাকি", "Previous Due")} value={money(bill.previousDue)}/>
        <Detail name={t("ছাড়", "Discount")} value={money(bill.discount)}/>
        <Detail name={t("সর্বশেষ পরিশোধের তারিখ", "Last Payment Date")} value={bill.lastPaymentDate ?? unavailable}/>
        {bill.paymentHistory && <Detail name={t("পরিশোধের সারাংশ", "Payment History Summary")}
          value={bn ? `${new Intl.NumberFormat("bn-BD").format(bill.paymentHistory.count)}টি পরিশোধ, মোট ${money(bill.paymentHistory.totalPaid)}`
            : `${bill.paymentHistory.count} payments, ${money(bill.paymentHistory.totalPaid)} total`}/>}
        <Detail name={t("মোট পরিশোধযোগ্য", "Total Payable")} value={money(bill.totalPayable)} primary/>
      </dl>
      {bill.totalPayable !== null && bill.totalPayable > 0 && (result.payPath ?
        <a className="bill-lookup__button" href={result.payPath}>{t("পরিশোধ করুন", "Continue to payment")}</a> :
        <p>{t("এই পেজে অনলাইন পেমেন্ট এখন পাওয়া যাচ্ছে না।",
          "Online payment is not currently available on this page.")}</p>)}
    </section>}
  </main>;
}

function Detail({name,value,note,primary}: {name:string;value:string;note?:string;primary?:boolean}) {
  return <div className={primary ? "bill-lookup__total" : undefined}><dt>{name}</dt>
    <dd><bdi>{value}</bdi>{note && <small>{note}</small>}</dd></div>;
}
