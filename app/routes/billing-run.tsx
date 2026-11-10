import { useEffect, useState } from "react";
import { Form, useFetcher, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";

function currentPeriod() {
  return new Date().toISOString().slice(0, 7);
}

function validPeriod(value: string) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && Number(value.slice(0, 4)) >= 2000 && Number(value.slice(0, 4)) <= 2100;
}

function lastDayOfPeriod(period: string) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

const money = (value: unknown) => "৳" + Number(value || 0).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function loader({ context, request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const requested = url.searchParams.get("period") || currentPeriod();
  const period = validPeriod(requested) ? requested : currentPeriod();
  const db = (context.cloudflare.env as Env).DB;
  const preview = await db.prepare(`
    SELECT
      SUM(CASE WHEN round(coalesce(c.monthly_bill,0),2)>0
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND (i.billing_period=? OR (i.billing_period IS NULL AND substr(i.issue_date,1,7)=?))) THEN 1 ELSE 0 END) AS eligible,
      SUM(CASE WHEN round(coalesce(c.monthly_bill,0),2)>0
        AND EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND (i.billing_period=? OR (i.billing_period IS NULL AND substr(i.issue_date,1,7)=?))) THEN 1 ELSE 0 END) AS already_billed,
      SUM(CASE WHEN round(coalesce(c.monthly_bill,0),2)<=0 THEN 1 ELSE 0 END) AS no_monthly_charge,
      coalesce(SUM(CASE WHEN round(coalesce(c.monthly_bill,0),2)>0
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND (i.billing_period=? OR (i.billing_period IS NULL AND substr(i.issue_date,1,7)=?)))
        THEN round(c.monthly_bill,2) ELSE 0 END),0) AS total_amount
    FROM customers c
    WHERE c.archived_at IS NULL AND lower(c.status)='active'
  `).bind(period,period,period,period,period,period).first();
  const settings = await db.prepare("SELECT enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email,invoice_generation_mode FROM monthly_billing_settings WHERE id=1").first();
  return { period, defaultDueDate: lastDayOfPeriod(period), preview, settings };
}

export default function BillingRunPage() {
  const { t } = useUiLanguage();
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<{ success?: boolean; error?: string; message?: string; period?: string; created?: number; total_amount?: number }>();
  const settingsFetcher = useFetcher<{ success?: boolean; error?: string; message?: string }>();
  const revalidator = useRevalidator();
  const [dueDate, setDueDate] = useState(data.defaultDueDate);
  const initialSettings = data.settings as {enabled:number;billing_day:number;billing_hour:number;billing_minute:number;due_day:number;notify_sms:number;notify_email:number;invoice_generation_mode:string};
  const [invoiceMode,setInvoiceMode] = useState(initialSettings?.invoice_generation_mode || "monthly_fixed_date");
  const [scheduleEnabled, setScheduleEnabled] = useState(Boolean(initialSettings?.enabled));
  const [billingDay, setBillingDay] = useState(Number(initialSettings?.billing_day || 1));
  const [billingHour, setBillingHour] = useState(Number(initialSettings?.billing_hour ?? 8));
  const [billingMinute, setBillingMinute] = useState(Number(initialSettings?.billing_minute ?? 0));
  const [dueDay, setDueDay] = useState(Number(initialSettings?.due_day || 10));
  const [notifySms, setNotifySms] = useState(Boolean(initialSettings?.notify_sms));
  const [notifyEmail, setNotifyEmail] = useState(Boolean(initialSettings?.notify_email));
  const [notice, setNotice] = useState("");
  const [settingsNotice, setSettingsNotice] = useState("");
  useEffect(() => {
    setDueDate(data.defaultDueDate);
    const s = data.settings as typeof initialSettings;
    setInvoiceMode(s?.invoice_generation_mode || "monthly_fixed_date");
    setScheduleEnabled(Boolean(s?.enabled));setBillingDay(Number(s?.billing_day||1));setBillingHour(Number(s?.billing_hour??8));setBillingMinute(Number(s?.billing_minute??0));
    setDueDay(Number(s?.due_day||10));setNotifySms(Boolean(s?.notify_sms));setNotifyEmail(Boolean(s?.notify_email));
  }, [data.period, data.defaultDueDate, data.settings]);
  useEffect(() => {
    if (!fetcher.data) return;
    setNotice(fetcher.data.success
      ? `${fetcher.data.message}: ${Number(fetcher.data.created || 0).toLocaleString("en-BD")} invoice(s), ${money(fetcher.data.total_amount)}. SMS queued: ${Number((fetcher.data as any).sms_queued||0)} · Email queued: ${Number((fetcher.data as any).email_queued||0)}.`
      : fetcher.data.error || "Monthly bill run failed.");
    if (fetcher.data.success) revalidator.revalidate();
  }, [fetcher.data, revalidator]);

  const preview = data.preview as { eligible?: number; already_billed?: number; no_monthly_charge?: number; total_amount?: number };
  const createRun = () => {
    if (!Number(preview.eligible || 0)) return;
    if (!window.confirm(`Generate ${Number(preview.eligible).toLocaleString("en-BD")} invoice(s) for ${data.period}?${notifySms||notifyEmail?" Selected SMS/email notifications will be queued for automatic delivery.":" No notifications will be queued."}`)) return;
    setNotice("");
    fetcher.submit({ period: data.period, due_date: dueDate, notify_sms: notifySms, notify_email: notifyEmail }, { method: "post", action: "/api/billing-runs", encType: "application/json" });
  };
  const saveSchedule = (event:React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();setSettingsNotice("");
    settingsFetcher.submit({invoice_generation_mode:invoiceMode,enabled:scheduleEnabled,billing_day:billingDay,billing_hour:billingHour,billing_minute:billingMinute,due_day:dueDay,notify_sms:notifySms,notify_email:notifyEmail},{method:"post",action:"/api/monthly-billing-settings",encType:"application/json"});
  };
  useEffect(()=>{if(!settingsFetcher.data)return;setSettingsNotice(settingsFetcher.data.success?t("Automatic billing schedule saved."):settingsFetcher.data.error||t("Settings could not be saved."));if(settingsFetcher.data.success)revalidator.revalidate();},[settingsFetcher.data,revalidator]);

  return <main className="run-page">
    <style>{`
      .run-page{max-width:1100px;margin:auto;color:#1e293b}.run-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.run-head h1{font-size:24px;margin:0}.run-muted{color:#64748b;font-size:13px;line-height:1.55}.run-card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:18px;margin-top:16px}.run-form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:end}.run-form label{display:block;font-size:12px;font-weight:700;margin-bottom:5px}.run-form input,.run-form select{width:100%;min-width:0;border:1px solid #cbd5e1;border-radius:7px;padding:10px;background:white}.run-checks{display:flex;gap:16px;align-items:center;flex-wrap:wrap}.run-checks label{display:flex;gap:7px;align-items:center;font-weight:500}.run-checks input{width:auto}.run-button{border:0;border-radius:8px;padding:11px 15px;background:#941b81;color:white;font-weight:700;cursor:pointer;min-height:42px}.run-button:disabled{opacity:.55;cursor:not-allowed}.run-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:16px}.run-stat{border:1px solid #e2e8f0;border-radius:9px;padding:13px}.run-stat small{display:block;color:#64748b}.run-stat strong{display:block;font-size:20px;margin-top:5px;overflow-wrap:anywhere}.run-notice{margin-top:14px;padding:11px;border-radius:8px;background:#eff6ff;color:#1e40af}.run-warning{border-left:4px solid #f59e0b;padding:10px 12px;background:#fffbeb;color:#713f12;margin-top:14px;font-size:13px;line-height:1.5}@media(max-width:740px){.run-form{grid-template-columns:1fr 1fr}.run-stats{grid-template-columns:1fr 1fr}}@media(max-width:450px){.run-form,.run-stats{grid-template-columns:1fr}.run-card{padding:13px}}
    `}</style>
    <header className="run-head"><div><h1>{t("Monthly Bill Generation")}</h1><p className="run-muted">{t("Preview the active customer cycle, then create one monthly invoice per eligible customer.")}</p></div><a href="/billing" className="run-button" style={{textDecoration:"none"}}>{t("Invoice Management")}</a></header>
    <section className="run-card">
      <Form method="get" action="/billing/run" className="run-form">
        <div><label htmlFor="billing-period">{t("Billing month")}</label><input id="billing-period" type="month" name="period" defaultValue={data.period} min="2000-01" max="2100-12" required /></div>
        <div><label htmlFor="billing-due-preview">{t("Due date preview")}</label><input id="billing-due-preview" type="date" value={data.defaultDueDate} readOnly /></div>
        <button className="run-button" type="submit">{t("Preview Month")}</button>
      </Form>
      <div className="run-stats">
        <div className="run-stat"><small>{t("Eligible invoices")}</small><strong>{Number(preview.eligible || 0).toLocaleString("en-BD")}</strong></div>
        <div className="run-stat"><small>{t("Preview total (BDT)")}</small><strong>{money(preview.total_amount)}</strong></div>
        <div className="run-stat"><small>{t("Already billed this month")}</small><strong>{Number(preview.already_billed || 0).toLocaleString("en-BD")}</strong></div>
        <div className="run-stat"><small>{t("Active customers without monthly charge")}</small><strong>{Number(preview.no_monthly_charge || 0).toLocaleString("en-BD")}</strong></div>
      </div>
      <div className="run-warning">{t("Only active, non-archived customers with a positive monthly bill are included. Customers already invoiced for this billing month are skipped, including cancelled invoices. Old invoices, due balances and payment records are not changed.")}</div>
    </section>
    <section className="run-card">
      <h2 style={{fontSize:17,marginTop:0}}>{t("Confirm invoice cycle")}</h2>
      <p className="run-muted">{t("Billing month:")} <b>{data.period}</b> · {t("Issue date:")} <b>{data.period}-01</b>. {t("The default due date is the last day of the month; adjust it if your billing policy uses a different date.")}</p>
      <div className="run-form">
        <div><label htmlFor="billing-due-date">{t("Invoice due date")}</label><input id="billing-due-date" type="date" value={dueDate} min={`${data.period}-01`} onChange={event => setDueDate(event.currentTarget.value)} required /></div>
        <div className="run-checks"><label><input type="checkbox" checked={notifySms} onChange={event=>setNotifySms(event.currentTarget.checked)}/> {t("Queue SMS")}</label><label><input type="checkbox" checked={notifyEmail} onChange={event=>setNotifyEmail(event.currentTarget.checked)}/> {t("Queue email")}</label></div>
        <button type="button" className="run-button" disabled={!Number(preview.eligible || 0) || fetcher.state !== "idle" || !dueDate} onClick={createRun}>{fetcher.state !== "idle" ? t("Generating.") : t("Generate Monthly Invoices")}</button>
      </div>
      {notice && <div className="run-notice" role="status">{notice}</div>}
    </section>
    <section className="run-card">
      <h2 style={{fontSize:17,marginTop:0}}>{t("Automatic monthly schedule")} · {t("Bangladesh time")}</h2>
      <p className="run-muted">Choose fixed-date or per-client billing dates. Per-client mode requires an explicit billing day for each client. Scheduled SMS/email is queued and delivered in small background batches. The schedule uses Asia/Dhaka time; choose a day from 1-31; dates beyond a month's length use its last day.</p>
      <Form className="run-form" onSubmit={saveSchedule}>
        <div><label htmlFor="schedule-enabled">{t("Automatic invoice generation")}</label><select id="schedule-enabled" value={scheduleEnabled?"on":"off"} onChange={event=>setScheduleEnabled(event.currentTarget.value==="on")}><option value="off">{t("Disabled")}</option><option value="on">{t("Enabled")}</option></select></div>
        <div><label htmlFor="invoice-mode">Invoice Generation Mode</label><select id="invoice-mode" value={invoiceMode} onChange={event=>setInvoiceMode(event.currentTarget.value)}><option value="monthly_fixed_date">Monthly Fixed Date</option><option value="client_billing_date">Client Billing Date</option></select></div>
        {invoiceMode==="monthly_fixed_date" && <div><label htmlFor="schedule-day">{t("Generate on day")}</label><select id="schedule-day" value={billingDay} onChange={event=>setBillingDay(Number(event.currentTarget.value))}>{Array.from({length:31},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select></div>}
        <div><label htmlFor="schedule-hour">{t("Generate at (Asia/Dhaka)")}</label><select id="schedule-hour" value={billingHour} onChange={event=>setBillingHour(Number(event.currentTarget.value))}>{Array.from({length:24},(_,i)=><option key={i} value={i}>{String(i).padStart(2,"0")}:00</option>)}</select></div>
        <div><label htmlFor="schedule-minute">{t("Minute")}</label><select id="schedule-minute" value={billingMinute} onChange={event=>setBillingMinute(Number(event.currentTarget.value))}>{Array.from({length:12},(_,i)=><option key={i*5} value={i*5}>{String(i*5).padStart(2,"0")}</option>)}</select></div>
        <div><label htmlFor="schedule-due-day">{t("Due day each month")}</label><select id="schedule-due-day" value={dueDay} onChange={event=>setDueDay(Number(event.currentTarget.value))}>{Array.from({length:31},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select></div>
        <div className="run-checks"><label><input type="checkbox" checked={notifySms} onChange={event=>setNotifySms(event.currentTarget.checked)}/> {t("Automatic SMS")}</label><label><input type="checkbox" checked={notifyEmail} onChange={event=>setNotifyEmail(event.currentTarget.checked)}/> {t("Automatic email")}</label></div>
        <button className="run-button" type="submit" disabled={settingsFetcher.state!=="idle"}>{settingsFetcher.state!=="idle"?t("Saving."):t("Save Schedule")}</button>
      </Form>
      {settingsNotice&&<div className="run-notice" role="status">{settingsNotice}</div>}
    </section>
  </main>;
}

