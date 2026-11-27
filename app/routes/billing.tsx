import {parseInvoiceWhatsappConfig} from "../lib/invoice-whatsapp.server";
import {invoiceDeliveryView,invoiceDeliveryBangla} from "../lib/invoice-delivery";
import { activationInvoiceSchemaReady, combinedActivationSchemaReady } from "../lib/activation-invoice-writer.server";
import { manualInvoiceCreationDisabled } from "../lib/activation-billing-review.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {PublishedFields} from "../components/PublishedFields";
import {formSections} from "../lib/ui-fields.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useFetcher, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZES = [10,25,50,100,250,500,1000];
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "billing.view")) throw new Response("Billing view permission required", { status: 403 });
  const db = env.DB;
  const url = new URL(request.url);
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page")) || 1));
  const limitRaw=url.searchParams.get("limit")||"";
  const showAll=limitRaw.toLowerCase()==="all";
  const requestedLimit=Number(limitRaw)||100;
  const selectedLimit=PAGE_SIZES.includes(requestedLimit)?requestedLimit:100;
  const status = ["unpaid","partial","paid","overdue","cancelled"].includes(url.searchParams.get("status") || "") ? url.searchParams.get("status")! : "";
  const q = (url.searchParams.get("q") || "").trim().slice(0,100);
  const rawCustomer = url.searchParams.get("customer") ?? url.searchParams.get("customer_id") ?? "";
  const customerId = /^\d+$/.test(rawCustomer) ? Number(rawCustomer) : 0;
  const requestedPeriod = url.searchParams.get("period") || "";
  const period = /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(requestedPeriod) ? requestedPeriod :
    new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit"}).format(new Date());
  const clauses: string[] = ["i.archived_at IS NULL", "i.customer_id = ?"];
  const admin=session.role==="admin"||session.role==="super_admin";
  const scope=admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,scopeArgs=admin?[]:[session.staffId];
  if (!Number.isSafeInteger(customerId) || customerId <= 0) {
    return {publishedSections:[],invoices:[],customers:[],summary:null,total:0,page:1,pages:1,limit:selectedLimit,
      showAll:false,status,q,period,customerId:null,selectedCustomer:null,canCreate:false};
  }
  const selectedCustomer=await db.prepare("SELECT c.id,c.name,c.phone,c.client_code,c.username,c.monthly_bill,c.package_id,c.status FROM customers c WHERE c.id=? AND c.archived_at IS NULL"+scope)
    .bind(customerId,...scopeArgs).first<{id:number;name:string;phone:string|null;client_code:string|null;username:string|null;monthly_bill:number|null;package_id:number|null;status:string|null}>();
  if(!selectedCustomer) throw new Response("Customer not found",{status:404});
  const args:(string|number)[]=[customerId,...scopeArgs];if(!admin)clauses.push(STAFF_CUSTOMER_SCOPE_SQL);
  const invoiceId=Number(url.searchParams.get("invoice_id"));
  if(Number.isSafeInteger(invoiceId)&&invoiceId>0){clauses.push("i.id = ?");args.push(invoiceId);}
  if (period) { clauses.push("COALESCE(i.billing_period,substr(i.issue_date,1,7)) = ?"); args.push(period); }
  if (status) { clauses.push("i.status = ?"); args.push(status); }
  if (q) {
    const pattern = "%"+q+"%";
    clauses.push(`(
      i.invoice_number LIKE ? OR CAST(i.id AS TEXT) LIKE ? OR
      c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR
      c.client_code LIKE ? OR c.username LIKE ? OR c.mobile_number LIKE ? OR
      c.address LIKE ? OR c.present_address LIKE ? OR c.permanent_address LIKE ? OR
      EXISTS (SELECT 1 FROM packages sp WHERE sp.id=c.package_id AND sp.name LIKE ?) OR
      EXISTS (SELECT 1 FROM payments pay WHERE pay.invoice_id=i.id AND pay.transaction_id LIKE ?) OR
      EXISTS (
        SELECT 1 FROM config_options sb
        LEFT JOIN config_options ssz ON ssz.id=sb.parent_id
        LEFT JOIN config_options sz ON sz.id=ssz.parent_id
        WHERE sb.id=c.box_id AND (sb.name LIKE ? OR ssz.name LIKE ? OR sz.name LIKE ?)
      )
    )`);
    args.push(...Array(16).fill(pattern));
  }
  const where = clauses.length ? "WHERE "+clauses.join(" AND ") : "";
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id ${where}`).bind(...args).first<{total:number}>();
  const total = Number(count?.total || 0);
  const limit = showAll ? Math.max(total,1) : selectedLimit;
  const pages = Math.max(1,Math.ceil(total/limit));
  const current = Math.min(page,pages);
  const withCoverage = await activationInvoiceSchemaReady(db);
  const withCombined = withCoverage && await combinedActivationSchemaReady(db);
  const [noticeSettings,smsSettings]=await Promise.all([
    db.prepare("SELECT notify_sms,notify_email FROM monthly_billing_settings WHERE id=1").first<{notify_sms:number;notify_email:number}>(),
    db.prepare("SELECT COUNT(DISTINCT key) AS configured FROM settings WHERE key IN ('sms_api_url','sms_api_key') AND trim(coalesce(value,''))<>''").first<{configured:number}>(),
  ]);
  const emailEnv=env as Env&{RESEND_API_KEY?:string;INVOICE_FROM_EMAIL?:string};
  const emailConfigured=Boolean(emailEnv.RESEND_API_KEY?.trim()&&emailEnv.INVOICE_FROM_EMAIL?.trim());
  const smsConfigured=Number(smsSettings?.configured)===2;
  const whatsappConfig=parseInvoiceWhatsappConfig((env as Env&{WHATSAPP_INVOICE_API?:string}).WHATSAPP_INVOICE_API);
  const whatsappReady=Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_whatsapp_delivery'").first());
  const whatsappEnabled=!!whatsappConfig&&whatsappConfig.liveFromMs!==null&&whatsappConfig.liveFromMs<=Date.now();
  const whatsappSql=whatsappReady?`(SELECT json_object('status',w.status,'reason',w.reason,'providerCode',w.provider_error_code) FROM invoice_whatsapp_delivery w WHERE w.invoice_id=i.id)`:"NULL";

  const noticeSql=(channel:"sms"|"email")=>`COALESCE(
    (SELECT json_object('status',q.status,'reason',q.last_error) FROM invoice_notification_queue q
      WHERE q.invoice_id=i.id AND q.channel='${channel}'),
    (SELECT json_object('status',n.status,'reason',n.detail) FROM invoice_notifications n
      WHERE n.invoice_id=i.id AND n.channel='${channel}' ORDER BY n.id DESC LIMIT 1))`;

  const coverageFields = withCoverage ? `
    , coverage.start_date AS service_from, coverage.end_date AS service_through,
    CAST(julianday(coverage.end_date)-julianday(coverage.start_date)+1 AS INTEGER) AS service_days,
    CASE WHEN coverage.invoice_id IS NULL THEN NULL
      ${withCombined?"WHEN combined.invoice_id IS NOT NULL THEN 'partial_full'":""}
      WHEN i.notes LIKE 'First bill (Partial). Service coverage %' THEN 'partial'
      WHEN i.notes LIKE 'First bill (Full). Service coverage %' THEN 'full'
      WHEN i.notes LIKE 'First bill (Custom). Service coverage %' THEN 'custom' END AS opening_bill
    ${withCombined?", combined.partial_end, date(combined.partial_end,'+1 day') AS full_start, combined.partial_poisha, combined.full_poisha":""}
  ` : "";
  const coverageJoin = withCoverage ? "LEFT JOIN activation_invoice_coverage coverage ON coverage.invoice_id=i.id AND coverage.customer_id=i.customer_id" : "";
  const combinedJoin=withCombined?"LEFT JOIN activation_invoice_combined combined ON combined.invoice_id=coverage.invoice_id":"";
  const {results: invoices} = await db.prepare(`
    SELECT i.id,i.invoice_number,i.customer_id,i.amount,i.status,i.issue_date,i.due_date,i.paid_date,
      i.payment_method,c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,
      ${noticeSql("sms")} AS sms_raw,${noticeSql("email")} AS email_raw,${whatsappSql} AS whatsapp_raw,i.created_at AS notice_invoice_created,
      CASE WHEN trim(coalesce(c.phone,''))<>'' OR trim(coalesce(c.mobile_number,''))<>'' THEN 1 ELSE 0 END AS has_sms_contact,
      CASE WHEN trim(coalesce(c.email,''))<>'' THEN 1 ELSE 0 END AS has_email_contact ${coverageFields}
    FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id ${coverageJoin} ${combinedJoin} ${where}
    ORDER BY i.created_at DESC,i.id DESC LIMIT ? OFFSET ?
  `).bind(...args,limit,(current-1)*limit).all<{sms_raw:string|null;email_raw:string|null;has_sms_contact:number;has_email_contact:number;whatsapp_raw:string|null;notice_invoice_created:string;[key:string]:unknown}>();
  // Provider responses can contain contact data or request details. Only the
  // approved summaries, not the raw diagnostics, may leave the loader.
  const deliveryInvoices=invoices.map(({sms_raw,email_raw,whatsapp_raw,notice_invoice_created,has_sms_contact,has_email_contact,...invoice})=>{
    const created=Date.parse(String(notice_invoice_created||"").replace(" ","T")+(String(notice_invoice_created||"").endsWith("Z")?"":"Z"));
    let whatsappRecord=whatsapp_raw;
    if((!whatsappReady||!whatsappConfig)&&(!whatsapp_raw||whatsapp_raw.includes('"status":"queued"')))whatsappRecord=JSON.stringify({status:"not_configured",reason:"provider_setup"});
    else if(whatsappConfig&&whatsapp_raw?.includes('"status":"queued"')){
      if(whatsappConfig.liveFromMs!==null && created<whatsappConfig.liveFromMs)whatsappRecord=JSON.stringify({status:"skipped",reason:"before_activation"});
      else if(!whatsappEnabled)whatsappRecord=JSON.stringify({status:"skipped",reason:"disabled"});
    }
    return ({
    ...invoice,
    smsDelivery:invoiceDeliveryView("sms",sms_raw,noticeSettings?noticeSettings.notify_sms===1:null,has_sms_contact===1,smsConfigured),
    emailDelivery:invoiceDeliveryView("email",email_raw,noticeSettings?noticeSettings.notify_email===1:null,has_email_contact===1,emailConfigured),
    whatsappDelivery:invoiceDeliveryView("whatsapp",whatsappRecord,whatsappEnabled,has_sms_contact===1,!!whatsappConfig&&whatsappReady),
    });
  });
  const customers=(selectedCustomer.status||"").trim().toLowerCase()==="active"?[selectedCustomer]:[];
  const canCreate=customers.length>0&&hasPermission(session,"billing.create_invoice")&&!await manualInvoiceCreationDisabled(env);
  const summary = await db.prepare(`SELECT
    COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status)='completed'),0),0) ELSE 0 END),0) AS due,
    COALESCE((SELECT SUM(p.amount+p.advance_amount) FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN customers c ON c.id=i.customer_id WHERE lower(p.payment_status)='completed' AND i.archived_at IS NULL AND i.customer_id=? AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? ${scope}),0) AS collected
    FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND i.customer_id=? AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? ${scope}`).bind(customerId,period,...scopeArgs,customerId,period,...scopeArgs).first();
  return {publishedSections:canCreate?await formSections(db,"billing"):[],invoices:deliveryInvoices,customers,summary,total,page:current,pages,limit,showAll,status,q,period,customerId,selectedCustomer,canCreate};
}

const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
export default function BillingPage(){
   const { t, language } = useUiLanguage();
 const billLabels=language==="bn"?{partial:"আংশিক বিল",full:"পূর্ণ বিল",combined:"খুচরা + পূর্ণ বিল",custom:"নিজের দেওয়া তারিখের বিল",period:"সেবার সময়কাল",days:"দিন",amount:"বিলের অঙ্ক"}:{partial:"Opening bill: Partial",full:"Opening bill: Full",combined:"Opening bill: Partial + Full",custom:"Opening bill: Custom",period:"Service period",days:"days",amount:"Invoice amount"};
const data=useLoaderData<typeof loader>();
 const fetcher=useFetcher<any>();
 const revalidator=useRevalidator();
 const initialCustomer=data.customers.find((x:any)=>Number(x.id)===Number(data.customerId)) as any;
 const [customerId,setCustomerId]=useState(data.customerId?String(data.customerId):"");
 const [amount,setAmount]=useState(initialCustomer?String(initialCustomer.monthly_bill||""):"");
 const [dueDate,setDueDate]=useState("");
 const [notes,setNotes]=useState("");
 const [notice,setNotice]=useState("");
 useEffect(()=>{const customer=data.customers.find((x:any)=>Number(x.id)===Number(data.customerId)) as any;setCustomerId(data.customerId?String(data.customerId):"");setAmount(customer?String(customer.monthly_bill||""):"");},[data.customerId]);
 useEffect(()=>{ if(fetcher.data){const smsStatus=t(fetcher.data.sms_sent?"Sent":"Not sent");const emailRaw=String(fetcher.data.email_status||"unknown");const emailKey=emailRaw.toLowerCase();const emailStatus=emailKey==="sent"||emailKey==="not sent"||emailKey==="unknown"?t(emailKey==="sent"?"Sent":emailKey==="not sent"?"Not sent":"Unknown"):emailRaw;const successMessage=t("Invoice created. SMS: {sms} · Email: {email}").replace("{sms}",smsStatus).replace("{email}",emailStatus);setNotice(fetcher.data.success ? successMessage : (fetcher.data.message||fetcher.data.error||t("Invoice creation failed"))); if(fetcher.data.success){setCustomerId("");setAmount("");setDueDate("");setNotes("");revalidator.revalidate();}} },[fetcher.data]);
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{event.preventDefault();setNotice("");const inputs=new FormData(event.currentTarget);const custom_fields=Object.fromEntries([...new Set([...inputs.keys()].filter(k=>k.startsWith("ui_field.")))].map(k=>[k.slice(9),inputs.getAll(k).map(String)]));fetcher.submit({custom_fields,customer_id:Number(customerId),amount:Number(amount),due_date:dueDate,notes},{method:"post",action:"/api/invoices",encType:"application/json"});};
 const pageUrl=(p:number)=>"/billing?page="+p+"&limit="+(data.showAll?"all":data.limit)+"&status="+encodeURIComponent(data.status)+"&q="+encodeURIComponent(data.q)+(data.customerId?"&customer="+data.customerId:"")+(data.period?"&period="+encodeURIComponent(data.period):"");
 return <div className="bill-page">
 <style>{`
 .bill-page{color:#1e293b}.bill-head{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:18px}.bill-head h1{font-size:24px;margin:0}.bill-muted{color:#718096;font-size:12px}.bill-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:16px 0}.bill-stat,.bill-card{background:#fff;border:1px solid #e2e8f0;border-radius:11px;padding:15px}.bill-stat small{display:block;color:#64748b}.bill-stat strong{display:block;font-size:20px;margin-top:6px;overflow-wrap:anywhere}.bill-grid{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;align-items:start}.bill-card h2{font-size:16px;margin:0 0 13px}.bill-form label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.bill-form input,.bill-form select,.bill-form textarea,.bill-filter input,.bill-filter select{width:100%;border:1px solid #cbd5e1;border-radius:7px;padding:10px;background:#fff;color:#1e293b}.bill-form button{width:100%;border:0;border-radius:8px;background:#1d4ed8;color:#fff;padding:11px;margin-top:13px;font-weight:700}.bill-form button:disabled{opacity:.55}.bill-filter{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.bill-filter input{flex:1;min-width:150px}.bill-filter select{width:auto}.bill-table-wrap{overflow:auto}.bill-table{width:100%;border-collapse:collapse;min-width:690px;font-size:12px}.bill-table th{text-align:left;background:#f8fafc;color:#475569;padding:11px 9px}.bill-table td{padding:11px 9px;border-bottom:1px solid #edf0f4}.bill-status{padding:4px 8px;border-radius:20px;background:#fff7ed;color:#9a5410;font-size:10px}.bill-status.paid{background:#dcfce7;color:#166534}.bill-pages{display:flex;justify-content:space-between;gap:10px;align-items:center;margin-top:13px;font-size:12px}.bill-pages a{border:1px solid #cbd5e1;border-radius:6px;padding:7px 10px}.bill-notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:8px;font-size:12px;margin:10px 0}.bill-empty{text-align:center;padding:24px;color:#94a3b8}@media(max-width:1100px){.bill-grid{grid-template-columns:1fr}.bill-stats{grid-template-columns:1fr 1fr 1fr}}@media(max-width:520px){.bill-stats{grid-template-columns:1fr}.bill-card{padding:12px}}`}</style>
 <header className="bill-head"><div><h1>{t("Billing & Invoice")}</h1><div className="bill-muted">{t("Invoice records, due tracking and delivery status")}</div></div><a href="/billing/collections" style={{background:"#1e3a5f",color:"#fff",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700}}>{t("Daily Bill Collection →")}</a><a href="/billing/payment-settlements" style={{background:"#ecfdf5",color:"#047857",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700,border:"1px solid #b7edd5"}}>{t("Payment Settlements")}</a><a href="/billing/daily-operations" style={{background:"#eff6ff",color:"#164e91",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700,border:"1px solid #bfdbfe"}}>{t("Daily Billing Preview")}</a><span className="bill-muted">{data.total} invoices</span></header>
 {!data.selectedCustomer?<section className="bill-card"><h2>{t("Invoice Records")}</h2><p>{language==="bn"?"বিলিং লিস্ট থেকে একজন ক্লায়েন্ট সিলেক্ট করে Invoice Records চাপুন।":"Select one customer in Billing List, then open Invoice Records."}</p><Link to={"/billing/list?period="+encodeURIComponent(data.period)}>{t("Billing List")} →</Link></section>:<>
 <p><Link to={"/billing/list?period="+encodeURIComponent(data.period)}>← {t("Billing List")}</Link> · <strong>{data.selectedCustomer.name}</strong>{data.selectedCustomer.client_code?" · "+data.selectedCustomer.client_code:""}</p>
 <section className="bill-stats"><div className="bill-stat"><small>{t("Total invoices")}</small><strong>{Number((data.summary as any)?.total||0).toLocaleString("en-BD")}</strong></div><div className="bill-stat"><small>{t("Total collected")}</small><strong>{money((data.summary as any)?.collected)}</strong></div><div className="bill-stat"><small>{t("Outstanding due")}</small><strong>{money((data.summary as any)?.due)}</strong></div></section><div className="bill-muted">{t("Cash received is based on completed payment entries.")}</div>
 <div className="bill-grid" style={!data.canCreate?{gridTemplateColumns:"1fr"}:undefined}>{data.canCreate&&<section className="bill-card"><h2>{t("Create Invoice")}</h2><div className="bill-muted">{t("Customer bill will be saved before delivery attempts.")}</div>
 <form className="bill-form" onSubmit={submit}><label>{t("Customer *")}</label><select required value={customerId} onChange={e=>{setCustomerId(e.target.value);const c=data.customers.find((x:any)=>String(x.id)===e.target.value) as any;if(c)setAmount(String(c.monthly_bill||""));}}><option value="">{t("Select customer")}</option>{data.customers.map((c:any)=><option key={c.id} value={c.id}>{c.name} · {c.client_code||t("No Code")} · {c.phone||t("No mobile")} · #{c.id}</option>)}</select>
 <label>{t("Invoice amount (BDT) *")}</label><input type="number" min="0.01" max="100000000" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)} placeholder={t("e.g. 1000")}/>
 <label>{t("Due date")}</label><input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)}/>
 <label>{t("Notes")}</label><textarea rows={3} maxLength={1000} value={notes} onChange={e=>setNotes(e.target.value)} placeholder={t("Optional note")}/>
 <PublishedFields sections={data.publishedSections}/><button type="submit" disabled={fetcher.state!=="idle"||!customerId||!amount}>{fetcher.state!=="idle"?t("Creating..."):t("Create & Send Invoice")}</button></form>
 {notice&&<div className="bill-notice" role="status">{notice}</div>}
 <p className="bill-muted">{t("SMS/Email delivery depends on provider configuration. Invoice link supports print / save as PDF.")}</p></section>}
 <section className="bill-card"><h2>{t("Invoice Records")}</h2><Form method="get" action="/billing" className="bill-filter"><input key={data.period} name="period" type="month" aria-label={language==="bn"?"বিলের মাস":"Billing month"} defaultValue={data.period} required/><input name="q" defaultValue={data.q} placeholder={t("Search invoice, Customer Code, name, mobile, PPPoE, package, transaction ID...")}/><select name="status" defaultValue={data.status}><option value="">{t("All statuses")}</option><option value="unpaid">{t("Unpaid")}</option><option value="partial">{t("Partially Paid")}</option><option value="overdue">{t("Overdue")}</option><option value="paid">{t("Paid")}</option><option value="cancelled">{t("Cancelled")}</option></select>{data.customerId&&<input type="hidden" name="customer" value={data.customerId}/>}<label style={{display:"flex",alignItems:"center",gap:6,fontSize:12,margin:0,whiteSpace:"nowrap"}}>{t("Show entries")}<select name="limit" defaultValue={data.showAll?"all":String(data.limit)} onChange={e=>e.currentTarget.form?.requestSubmit()} style={{width:82,padding:"7px 8px"}}>{PAGE_SIZES.map(size=><option key={size} value={size}>{size.toLocaleString("en-BD")}</option>)}<option value="all">{t("All")}</option></select></label><button style={{border:0,borderRadius:7,padding:"9px 13px",background:"#1e293b",color:"#fff"}}>{t("Filter")}</button></Form>
 <div className="bill-table-wrap"><table className="bill-table"><thead><tr><th>{t("Invoice")}</th><th>{t("Customer")}</th><th>{t("Amount")}</th><th>{t("Due")}</th><th>{t("Status")}</th><th>{t("SMS")}</th><th>{t("Email")}</th><th>WhatsApp</th></tr></thead><tbody>{data.invoices.map((i:any)=><tr key={i.id}><td><b>{i.invoice_number}</b><div className="bill-muted">#{i.id}</div>{!["cancelled","canceled"].includes(String(i.status).toLowerCase())&&<a href={"/billing/invoices/print?customer_id="+data.customerId+"&invoice_id="+i.id} target="_blank" rel="noopener noreferrer">{language==="bn"?"প্রিন্ট / PDF":"Print / PDF"}</a>}{i.service_from&&<details className="bill-muted"><summary>{i.opening_bill==="partial"?billLabels.partial:i.opening_bill==="full"?billLabels.full:i.opening_bill==="custom"?billLabels.custom:i.opening_bill==="partial_full"?billLabels.combined:billLabels.period}</summary><div>{i.service_from} – {i.service_through} ({i.service_days} {billLabels.days})</div>{i.opening_bill==="partial_full"&&<><div>{t("Partial")}: {i.service_from} – {i.partial_end} · {money(i.partial_poisha/100)}</div><div>{t("Full")}: {i.full_start} – {i.service_through} · {money(i.full_poisha/100)}</div></>}<div>{billLabels.amount}: {money(i.amount)}</div></details>}</td><td>{i.customer_name||"—"}<div className="bill-muted">{i.client_code ? `Code: ${i.client_code}` : ""}{i.customer_phone ? ` · ${i.customer_phone}` : ""}{i.username ? ` · PPPoE: ${i.username}` : ""}</div></td><td>{money(i.amount)}</td><td>{i.due_date||"—"}</td><td><span className={"bill-status "+(i.status==="paid"?"paid":"")}>{i.status}</span></td><td><InvoiceDeliveryCell delivery={i.smsDelivery} bn={language==="bn"}/></td><td><InvoiceDeliveryCell delivery={i.emailDelivery} bn={language==="bn"}/></td><td><InvoiceDeliveryCell delivery={i.whatsappDelivery} bn={language==="bn"}/></td></tr>)}</tbody></table>{!data.invoices.length&&<div className="bill-empty">{t("No invoice records found.")}</div>}</div>
 <div className="bill-pages"><span>Page {data.page} of {data.pages} · {data.total} records</span><span><a href={pageUrl(Math.max(1,data.page-1))}>{t("Previous")}</a> <a href={pageUrl(Math.min(data.pages,data.page+1))}>{t("Next")}</a></span></div>
 </section></div></>}</div>;
}

function InvoiceDeliveryCell({delivery,bn}:{delivery:{label:string;reason?:string;providerCode?:number};bn:boolean}){
  const text=(key:string)=>bn?invoiceDeliveryBangla[key]||key:key;
  return <><strong>{text(delivery.label)}</strong>{delivery.reason&&<div className="bill-muted" style={{whiteSpace:"normal",minWidth:140,maxWidth:240}}>{text(delivery.reason)}{delivery.providerCode?` · Meta ${delivery.providerCode}`:null}</div>}</>;
}
