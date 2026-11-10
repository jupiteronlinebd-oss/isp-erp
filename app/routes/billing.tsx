import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, useFetcher, useLoaderData, useSearchParams, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";

const PAGE_SIZE = 20;
export async function loader({ context, request }: LoaderFunctionArgs) {
  const staff = await getStaffSession(context.cloudflare.env as AuthEnv, request);
  if (!staff || !hasPermission(staff, "invoices.create")) throw new Response("Invoice creation permission required", { status: 403 });
  const db = (context.cloudflare.env as Env).DB;
  const url = new URL(request.url);
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page")) || 1));
  const status = ["unpaid","paid","overdue","cancelled"].includes(url.searchParams.get("status") || "") ? url.searchParams.get("status")! : "";
  const q = (url.searchParams.get("q") || "").trim().slice(0,100);
  const clauses: string[] = [];
  const args: (string|number)[] = [];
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
  const pages = Math.max(1,Math.ceil(total/PAGE_SIZE));
  const current = Math.min(page,pages);
  const {results: invoices} = await db.prepare(`
    SELECT i.id,i.invoice_number,i.customer_id,i.amount,i.status,i.issue_date,i.due_date,i.paid_date,
      i.payment_method,c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,
      (SELECT n.status FROM invoice_notifications n WHERE n.invoice_id=i.id AND n.channel='sms' ORDER BY n.id DESC LIMIT 1) AS sms_status,
      (SELECT n.status FROM invoice_notifications n WHERE n.invoice_id=i.id AND n.channel='email' ORDER BY n.id DESC LIMIT 1) AS email_status
    FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id ${where}
    ORDER BY i.created_at DESC,i.id DESC LIMIT ? OFFSET ?
  `).bind(...args,PAGE_SIZE,(current-1)*PAGE_SIZE).all();
  const {results: customers} = await db.prepare("SELECT id,name,phone,monthly_bill,package_id FROM customers WHERE status != 'left' ORDER BY name LIMIT 500").all();
  const selectedId = Number(url.searchParams.get("customer_id"));
  const selectedCustomer = Number.isSafeInteger(selectedId) && selectedId > 0
    ? await db.prepare("SELECT id,name,phone,monthly_bill,package_id FROM customers WHERE id=? AND archived_at IS NULL AND status != 'left'").bind(selectedId).first()
    : null;
  const summary = await db.prepare(`SELECT
    COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN status!='cancelled' THEN amount ELSE 0 END),0) AS generated_amount,
    SUM(CASE WHEN status='paid' THEN 1 ELSE 0 END) AS paid_count,
    SUM(CASE WHEN status='unpaid' THEN 1 ELSE 0 END) AS unpaid_count,
    SUM(CASE WHEN status='overdue' THEN 1 ELSE 0 END) AS overdue_count,
    COALESCE(SUM(CASE WHEN status IN ('unpaid','overdue') THEN amount ELSE 0 END),0) AS due,
    COALESCE(SUM(CASE WHEN status='paid' THEN amount ELSE 0 END),0) AS collected
    FROM invoices`).first();
  return {invoices,customers,selectedCustomer,summary,total,page:current,pages,status,q};
}

const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
export default function BillingPage(){
   const { t } = useUiLanguage();
const data=useLoaderData<typeof loader>();
 const fetcher=useFetcher<any>();
 const revalidator=useRevalidator();
 const [searchParams]=useSearchParams();
 const [customerId,setCustomerId]=useState(String((data.selectedCustomer as any)?.id||""));
 const [amount,setAmount]=useState((data.selectedCustomer as any)?.monthly_bill!=null?String((data.selectedCustomer as any).monthly_bill):"");
 const [dueDate,setDueDate]=useState("");
 const [notes,setNotes]=useState("");
 const [notice,setNotice]=useState("");
 useEffect(()=>{ if(fetcher.data){setNotice(fetcher.data.success ? "Invoice created. SMS: "+(fetcher.data.sms_sent?"sent": "not sent")+" · Email: "+(fetcher.data.email_status||"unknown") : (fetcher.data.message||fetcher.data.error||"Invoice creation failed")); if(fetcher.data.success){setCustomerId("");setAmount("");setDueDate("");setNotes("");revalidator.revalidate();}} },[fetcher.data]);
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{event.preventDefault();setNotice("");fetcher.submit({customer_id:Number(customerId),amount:Number(amount),due_date:dueDate,notes},{method:"post",action:"/api/invoices",encType:"application/json"});};
 const pageUrl=(p:number)=>"/billing?page="+p+"&status="+encodeURIComponent(data.status)+"&q="+encodeURIComponent(data.q);
 return <div className="bill-page">
 <style>{`
 .bill-page{color:#1e293b}.bill-head{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:18px}.bill-head h1{font-size:24px;margin:0}.bill-muted{color:#718096;font-size:12px}.bill-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:16px 0}.bill-stat,.bill-card{background:#fff;border:1px solid #e2e8f0;border-radius:11px;padding:15px}.bill-stat small{display:block;color:#64748b}.bill-stat strong{display:block;font-size:20px;margin-top:6px;overflow-wrap:anywhere}.bill-grid{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;align-items:start}.bill-card h2{font-size:16px;margin:0 0 13px}.bill-form label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.bill-form input,.bill-form select,.bill-form textarea,.bill-filter input,.bill-filter select{width:100%;border:1px solid #cbd5e1;border-radius:7px;padding:10px;background:#fff;color:#1e293b}.bill-form button{width:100%;border:0;border-radius:8px;background:#1d4ed8;color:#fff;padding:11px;margin-top:13px;font-weight:700}.bill-form button:disabled{opacity:.55}.bill-quick-filters{display:flex;flex-wrap:wrap;gap:7px;margin:0 0 12px}.bill-quick-filters a{display:inline-block;padding:7px 11px;border-radius:18px;border:1px solid #cbd5e1;color:#334155;font-size:12px;font-weight:700;text-decoration:none}.bill-quick-filters a[aria-current="page"]{background:#21465e;border-color:#21465e;color:white}.bill-filter{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.bill-filter input{flex:1;min-width:150px}.bill-filter select{width:auto}.bill-table-wrap{overflow:auto}.bill-table{width:100%;border-collapse:collapse;min-width:690px;font-size:12px}.bill-table th{text-align:left;background:#f8fafc;color:#475569;padding:11px 9px}.bill-table td{padding:11px 9px;border-bottom:1px solid #edf0f4}.bill-status{padding:4px 8px;border-radius:20px;background:#fff7ed;color:#9a5410;font-size:10px}.bill-status.paid{background:#dcfce7;color:#166534}.bill-pages{display:flex;justify-content:space-between;gap:10px;align-items:center;margin-top:13px;font-size:12px}.bill-pages a{border:1px solid #cbd5e1;border-radius:6px;padding:7px 10px}.bill-notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:8px;font-size:12px;margin:10px 0}.bill-empty{text-align:center;padding:24px;color:#94a3b8}@media(max-width:1100px){.bill-grid{grid-template-columns:1fr}.bill-stats{grid-template-columns:1fr 1fr 1fr}}@media(max-width:520px){.bill-stats{grid-template-columns:1fr}.bill-card{padding:12px}}`}</style>
 <header className="bill-head"><div><h1>{t("Billing & Invoice")}</h1><div className="bill-muted">{t("Invoice generation, due tracking and delivery status")}</div></div><a href="/billing/collections" style={{background:"#1e3a5f",color:"#fff",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700}}>{t("Daily Bill Collection →")}</a><span className="bill-muted">{data.total} invoices</span></header>
 <section className="bill-stats"><div className="bill-stat"><small>{t("Total invoices")}</small><strong>{Number((data.summary as any)?.total||0).toLocaleString("en-BD")}</strong></div><div className="bill-stat"><small>{t("Total collected")}</small><strong>{money((data.summary as any)?.collected)}</strong></div><div className="bill-stat"><small>{t("Outstanding due")}</small><strong>{money((data.summary as any)?.due)}</strong></div><div className="bill-stat"><small>{t("Generated amount")}</small><strong>{money((data.summary as any)?.generated_amount)}</strong></div><div className="bill-stat"><small>{t("Paid invoices")}</small><strong>{Number((data.summary as any)?.paid_count||0).toLocaleString("en-BD")}</strong></div><div className="bill-stat"><small>{t("Unpaid invoices")}</small><strong>{Number((data.summary as any)?.unpaid_count||0).toLocaleString("en-BD")}</strong></div><div className="bill-stat"><small>{t("Overdue invoices")}</small><strong>{Number((data.summary as any)?.overdue_count||0).toLocaleString("en-BD")}</strong></div></section>
 <div className="bill-grid"><section className="bill-card"><h2>{t("Create Invoice")}</h2><div className="bill-muted">{t("Customer bill will be saved before delivery attempts.")}</div>
 <form className="bill-form" onSubmit={submit}><label>{t("Customer *")}</label><select required value={customerId} onChange={e=>{setCustomerId(e.target.value);const c=data.customers.find((x:any)=>String(x.id)===e.target.value) as any;if(c)setAmount(String(c.monthly_bill||""));}}><option value="">{t("Select customer")}</option>{data.selectedCustomer&&!data.customers.some((c:any)=>c.id===(data.selectedCustomer as any).id)&&<option value={(data.selectedCustomer as any).id}>{(data.selectedCustomer as any).name} · {(data.selectedCustomer as any).phone}</option>}{data.customers.map((c:any)=><option key={c.id} value={c.id}>{c.name} · {c.phone}</option>)}</select>
 <label>{t("Invoice amount (BDT) *")}</label><input type="number" min="0.01" max="100000000" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)} placeholder="e.g. 1000"/>
 <label>{t("Due date")}</label><input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)}/>
 <label>{t("Notes")}</label><textarea rows={3} maxLength={1000} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Optional note"/>
 <button type="submit" disabled={fetcher.state!=="idle"||!customerId||!amount}>{fetcher.state!=="idle"?"Creating...":"Create & Send Invoice"}</button></form>
 {notice&&<div className="bill-notice" role="status">{notice}</div>}
 <p className="bill-muted">SMS/Email delivery depends on provider configuration. Invoice link supports print / save as PDF.</p></section>
 <section className="bill-card"><h2>{t("Invoice Records")}</h2><nav aria-label="Invoice status quick filters" className="bill-quick-filters">{[["","All"],["unpaid","Unpaid"],["overdue","Overdue"],["paid","Paid"],["cancelled","Cancelled"]].map(([value,label])=><a key={value} aria-current={data.status===value?"page":undefined} href={"/billing?status="+encodeURIComponent(value)+"&q="+encodeURIComponent(data.q)}>{t(label)}</a>)}</nav><Form method="get" action="/billing" className="bill-filter"><input name="q" defaultValue={data.q} placeholder="Search invoice, Customer Code, name, mobile, PPPoE, package, transaction ID..."/><select name="status" defaultValue={data.status}><option value="">{t("All statuses")}</option><option value="unpaid">{t("Unpaid")}</option><option value="overdue">{t("Overdue")}</option><option value="paid">{t("Paid")}</option><option value="cancelled">{t("Cancelled")}</option></select><button style={{border:0,borderRadius:7,padding:"9px 13px",background:"#1e293b",color:"#fff"}}>{t("Filter")}</button>{(data.q||data.status)&&<a href="/billing" style={{display:"inline-flex",alignItems:"center",padding:"9px 12px",borderRadius:7,border:"1px solid #cbd5e1",color:"#334155",fontWeight:700,fontSize:12}}>{t("Clear filters")}</a>}</Form>
 <div className="bill-table-wrap"><table className="bill-table"><thead><tr><th>{t("Invoice")}</th><th>{t("Customer")}</th><th>{t("Amount")}</th><th>{t("Due")}</th><th>{t("Status")}</th><th>{t("SMS")}</th><th>{t("Email")}</th></tr></thead><tbody>{data.invoices.map((i:any)=><tr key={i.id}><td><b>{i.invoice_number}</b><div className="bill-muted">#{i.id}</div></td><td>{i.customer_name||"—"}<div className="bill-muted">{i.client_code ? `Code: ${i.client_code}` : ""}{i.customer_phone ? ` · ${i.customer_phone}` : ""}{i.username ? ` · PPPoE: ${i.username}` : ""}</div></td><td>{money(i.amount)}</td><td>{i.due_date||"—"}</td><td><span className={"bill-status "+(i.status==="paid"?"paid":"")}>{i.status}</span></td><td>{i.sms_status||"—"}</td><td>{i.email_status||"—"}</td></tr>)}</tbody></table>{!data.invoices.length&&<div className="bill-empty">{t("No invoice records found.")}</div>}</div>
 <div className="bill-pages"><span>Page {data.page} of {data.pages} · {data.total} records</span><span><a aria-disabled={data.page<=1} style={{pointerEvents:data.page<=1?"none":undefined,opacity:data.page<=1?.45:1}} href={pageUrl(Math.max(1,data.page-1))}>{t("Previous")}</a> <a aria-disabled={data.page>=data.pages} style={{pointerEvents:data.page>=data.pages?"none":undefined,opacity:data.page>=data.pages?.45:1}} href={pageUrl(Math.min(data.pages,data.page+1))}>{t("Next")}</a></span></div>
 </section></div></div>;
}
