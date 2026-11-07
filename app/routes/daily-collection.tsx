import { Form, useFetcher, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";

const PAGE_SIZE = 25;
const METHODS = ["cash", "bank", "bkash", "nagad", "other"];
export async function loader({context,request}:LoaderFunctionArgs){
 const db=(context.cloudflare.env as Env).DB;
 const url=new URL(request.url);
 const page=Math.max(1,Number.parseInt(url.searchParams.get("page")||"1",10)||1);
 const period=["daily","monthly","yearly","custom"].includes(url.searchParams.get("period")||"")?(url.searchParams.get("period")||""):"custom";
 const periodValue=(url.searchParams.get("period_value")||"").slice(0,10);
 let from=(url.searchParams.get("from")||"").slice(0,10);
 let to=(url.searchParams.get("to")||"").slice(0,10);
 if(period==="daily"&&/^\d{4}-\d{2}-\d{2}$/.test(periodValue)){from=periodValue;to=periodValue;}
 if(period==="monthly"&&/^\d{4}-\d{2}$/.test(periodValue)){const [y,m]=periodValue.split("-").map(Number);from=periodValue+"-01";to=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);}
 if(period==="yearly"&&/^\d{4}$/.test(periodValue)){from=periodValue+"-01-01";to=periodValue+"-12-31";}
 const method=(url.searchParams.get("method")||"").toLowerCase();
 const status=(url.searchParams.get("status")||"").toLowerCase();
 const receivedBy=(url.searchParams.get("received_by")||"").slice(0,20);
 const approvedBy=(url.searchParams.get("approved_by")||"").slice(0,20);
 const q=(url.searchParams.get("q")||"").trim().slice(0,100);
 const zone=(url.searchParams.get("zone")||"").trim().slice(0,20);
 const where:string[]=[]; const args:(string|number)[]=[];
 if(from && /^\d{4}-\d{2}-\d{2}$/.test(from)){where.push("date(p.payment_date)>=date(?)");args.push(from);}
 if(to && /^\d{4}-\d{2}-\d{2}$/.test(to)){where.push("date(p.payment_date)<=date(?)");args.push(to);}
 if(METHODS.includes(method)){where.push("lower(p.payment_method)=?");args.push(method);}
 if(["completed","pending","failed","refunded"].includes(status)){where.push("lower(p.payment_status)=?");args.push(status);}
 if(/^\\d+$/.test(zone)){where.push("z.id=?");args.push(Number(zone));}
 if(/^\d+$/.test(receivedBy)){where.push("p.received_by=?");args.push(Number(receivedBy));}
 if(/^\d+$/.test(approvedBy)){where.push("p.approved_by=?");args.push(Number(approvedBy));}
 if(q){where.push("(c.name LIKE ? OR c.phone LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR i.invoice_number LIKE ? OR p.reference LIKE ? OR p.transaction_id LIKE ? OR p.notes LIKE ?)");args.push(...Array(8).fill("%"+q+"%"));}
 const clause=where.length?"WHERE "+where.join(" AND "):"";
 const count=await db.prepare(`SELECT COUNT(*) AS total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' ${clause}`).bind(...args).first<{total:number}>();
 const total=Number(count?.total||0); const pages=Math.max(1,Math.ceil(total/PAGE_SIZE)); const current=Math.min(page,pages);
 const {results:payments}=await db.prepare(`
  SELECT p.id,p.invoice_id,p.customer_id,p.amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.payment_status,p.notes,
   c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,c.monthly_bill,
   i.invoice_number,i.amount AS invoice_amount,z.name AS zone_name,
   CASE WHEN i.id IS NULL THEN NULL ELSE MAX(0,i.amount-COALESCE((SELECT SUM(px.amount) FROM payments px WHERE px.invoice_id=i.id AND lower(px.payment_status)='completed'),0)) END AS balance_due,
   sr.name AS received_by_name,sa.name AS approved_by_name
  FROM payments p
  LEFT JOIN customers c ON c.id=p.customer_id
  LEFT JOIN invoices i ON i.id=p.invoice_id
  LEFT JOIN staff sr ON sr.id=p.received_by
  LEFT JOIN staff sa ON sa.id=p.approved_by
  ${clause}
  ORDER BY p.payment_date DESC,p.id DESC LIMIT ? OFFSET ?
 `).bind(...args,PAGE_SIZE,(current-1)*PAGE_SIZE).all();
 const summary=await db.prepare(`SELECT COUNT(*) AS transactions,COALESCE(SUM(p.amount),0) AS received FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause}`).bind(...args).first();
 const {results:methodTotals}=await db.prepare(`SELECT lower(p.payment_method) AS method,COUNT(*) AS transactions,COALESCE(SUM(p.amount),0) AS received FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause} GROUP BY lower(p.payment_method) ORDER BY received DESC`).bind(...args).all();
 const due=await db.prepare(`SELECT COALESCE(SUM(MAX(0,i.amount-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status)='completed'),0))),0) AS due FROM invoices i WHERE i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')`).first();
 const {results:invoices}=await db.prepare(`
  SELECT i.id,i.invoice_number,i.customer_id,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,
   COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status)='completed'),0) AS received
  FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')
  ORDER BY i.due_date ASC,i.id DESC LIMIT 500
 `).all();
 const {results:staff}=await db.prepare("SELECT id,name FROM staff WHERE is_active=1 ORDER BY name LIMIT 300").all();
 const {results:zones}=await db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all();
 return {payments,invoices,staff,zones,summary,methodTotals,due,total,page:current,pages,from,to,period,periodValue,method,status,receivedBy,approvedBy,q,zone};
}
const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
const csvCell=(v:unknown)=>'"'+String(v??"").replace(/"/g,'""')+'"';
export default function DailyCollection(){
 const data=useLoaderData<typeof loader>() as any;
 const fetcher=useFetcher<any>(); const revalidator=useRevalidator();
 const [invoiceId,setInvoiceId]=useState(""); const [amount,setAmount]=useState("");
 const [method,setMethod]=useState("cash"); const [reference,setReference]=useState("");
 const [notes,setNotes]=useState(""); const [notice,setNotice]=useState("");
 const [customerModal,setCustomerModal]=useState(false); const [customerQuery,setCustomerQuery]=useState("");
 const [customerResults,setCustomerResults]=useState<any[]>([]); const [customerLoading,setCustomerLoading]=useState(false);
 const [selectedCustomer,setSelectedCustomer]=useState<any>(null);
 const customerInvoices=(data.invoices||[]).filter((x:any)=>selectedCustomer&&Number(x.customer_id)===Number(selectedCustomer.id)&&Number(x.amount)>Number(x.received||0));
 const selected=data.invoices?.find((x:any)=>String(x.id)===invoiceId);
 useEffect(()=>{if(!customerModal)return;const term=customerQuery.trim();if(term.length<2){setCustomerResults([]);setCustomerLoading(false);return;}const controller=new AbortController();setCustomerLoading(true);const timer=setTimeout(async()=>{try{const response=await fetch("/api/customers?q="+encodeURIComponent(term)+"&page=1&limit=12",{credentials:"same-origin",cache:"no-store",signal:controller.signal});const json=await response.json();setCustomerResults(response.ok&&json.success?json.data||[]:[]);}catch(e){if(!(e instanceof DOMException&&e.name==="AbortError"))setCustomerResults([]);}finally{if(!controller.signal.aborted)setCustomerLoading(false);}},250);return()=>{clearTimeout(timer);controller.abort();};},[customerModal,customerQuery]);
 useEffect(()=>{if(fetcher.data){setNotice(fetcher.data.success?("Payment saved. Remaining due: "+money(fetcher.data.remaining)):fetcher.data.error||"Payment failed");if(fetcher.data.success){setInvoiceId("");setAmount("");setReference("");setNotes("");setSelectedCustomer(null);setCustomerModal(false);setCustomerQuery("");revalidator.revalidate();}}},[fetcher.data]);
 const submit=(e:React.FormEvent<HTMLFormElement>)=>{e.preventDefault();setNotice("");fetcher.submit({invoice_id:Number(invoiceId),amount:Number(amount),payment_method:method,reference,notes},{method:"post",action:"/api/payments",encType:"application/json"});};
 const pageUrl=(p:number)=>{const params=new URLSearchParams();params.set("page",String(p));for(const [k,v] of [["from",data.from],["to",data.to],["period",data.period],["period_value",data.periodValue],["method",data.method],["status",data.status],["received_by",data.receivedBy],["approved_by",data.approvedBy],["q",data.q],["zone",data.zone]])if(v)params.set(k,v);return "/billing/collections?"+params.toString();};
 const exportCsv=()=>{const rows=[["Date","Customer Code","PPPoE Username","Customer Name","Mobile","Remarks","Monthly Bill","Received","Balance Due","Payment Method","Received By","Approved By"],...data.payments.map((p:any)=>[p.payment_date,p.client_code,p.username,p.customer_name,p.customer_phone,p.notes,p.monthly_bill,p.amount,p.balance_due,p.payment_method,p.received_by_name,p.approved_by_name])];const csv="\uFEFF"+rows.map((row:any[])=>row.map(csvCell).join(",")).join("\r\n");const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8;"}));const a=document.createElement("a");a.href=url;a.download="jupiterbd-daily-bill-collection.csv";a.click();URL.revokeObjectURL(url);};
 return <main className="collection">
 <style>{`
 .collection{color:#1e293b}.collection h1{font-size:24px;margin:0}.collection .muted{font-size:12px;color:#64748b}.collection .head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}.collection .tabs{display:flex;gap:8px;overflow:auto;margin:10px 0 16px}.collection .tab{white-space:nowrap;border:1px solid #d8e0e9;border-radius:8px;padding:9px 13px;background:#fff;color:#334155;font-size:12px;font-weight:700}.collection .tab.active{background:#1e3a5f;color:#fff;border-color:#1e3a5f}.collection .tab:disabled{opacity:.55}.collection .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:14px 0}.collection .stat,.collection .panel{background:white;border:1px solid #e2e8f0;border-radius:10px;padding:15px}.collection .stat strong{display:block;font-size:22px;margin-top:5px}.collection .layout{display:grid;grid-template-columns:minmax(260px,320px) minmax(0,1fr);gap:14px;align-items:start}.collection h2{font-size:16px;margin:0 0 12px}.collection label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.collection input,.collection select,.collection textarea{box-sizing:border-box;width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#1e293b;font-size:12px}.collection button{border:0;border-radius:8px;padding:12px 16px;background:#1e3a5f;color:#fff;font-weight:800;font-size:14px;cursor:pointer;min-height:44px}.collection button:disabled{opacity:.5;cursor:not-allowed}.collection form button[type=submit]{width:100%;margin-top:16px;background:#1d4ed8;min-height:50px;font-size:16px;font-weight:800;letter-spacing:.2px;box-shadow:0 3px 8px #1d4ed833}.collection .filters{display:grid;grid-template-columns:repeat(4,minmax(120px,1fr));gap:8px;margin-bottom:12px}.collection .actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0}.collection .actions .receive-cta{background:#1d4ed8;padding:13px 20px;min-height:48px;font-size:15px;font-weight:900;box-shadow:0 3px 9px #1d4ed833}.collection .actions .export-action{font-size:13px;font-weight:800}.collection .tablewrap{overflow:auto}.collection table{border-collapse:collapse;width:100%;min-width:1040px;font-size:11px}.collection th{background:#173b55;color:white;text-align:left;padding:10px 8px;white-space:nowrap}.collection td{padding:9px 8px;border-bottom:1px solid #edf0f4;vertical-align:top}.collection .small{font-size:10px;color:#64748b;margin-top:3px}.collection .status{display:inline-block;border-radius:20px;padding:4px 7px;background:#dcfce7;color:#166534;font-size:10px}.collection .status.pending{background:#fef3c7;color:#92400e}.collection .notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:7px;font-size:12px;margin-top:10px}.collection .customer-modal{position:fixed;inset:0;background:#0f172a99;z-index:10000;display:flex;align-items:center;justify-content:center;padding:14px}.collection .customer-dialog{background:#fff;border-radius:12px;width:min(560px,100%);max-height:85vh;overflow:auto;padding:18px;box-shadow:0 20px 60px #0005}.collection .customer-result{display:block;width:100%;text-align:left;background:#fff!important;color:#1e293b!important;border:1px solid #dbe3ed!important;margin-top:8px;padding:12px!important;min-height:unset!important}.collection .customer-result strong{font-size:14px}.collection .customer-result span{display:block;color:#64748b;font-size:12px;margin-top:4px}.collection .customer-selected{padding:12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;margin:12px 0;font-size:13px}.collection .modal-head{display:flex;justify-content:space-between;align-items:center;gap:10px}.collection .pages{display:flex;justify-content:space-between;gap:10px;margin-top:12px;font-size:12px}.collection .pages a{padding:7px;border:1px solid #cbd5e1;border-radius:6px}.collection .unavailable{font-size:11px;color:#64748b;padding:9px 12px;border:1px dashed #cbd5e1;border-radius:8px}@media(max-width:1050px){.collection .layout{grid-template-columns:1fr}.collection .filters{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:600px){.collection .stats{grid-template-columns:1fr 1fr}.collection .actions .receive-cta{width:100%;box-sizing:border-box}.collection .stat{padding:11px}.collection .stat strong{font-size:18px}.collection .panel{padding:12px}.collection .filters{grid-template-columns:1fr 1fr}.collection .head h1{font-size:20px}}@media print{.collection .head a,.collection .tabs,.collection .layout>section:first-child,.collection .filters,.collection .actions,.collection .pages{display:none!important}.collection .layout{display:block}.collection .panel{border:0;padding:0}.collection table{min-width:0;font-size:8px}.collection th,.collection td{padding:5px}}
 `}</style>
 <header className="head"><div><h1>Daily Bill Collection</h1><div className="muted">Customer collection ledger · Customer Code and PPPoE Username are separate</div></div><a href="/billing" style={{background:"#1e3a5f",color:"#fff",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700}}>← Billing & Invoice</a></header>
 <nav className="tabs" aria-label="Payment collection type"><span className="tab active">Collected Bills</span><span className="unavailable">Webhook Payments · Provider integration pending</span><span className="unavailable">Paybill Payments · Provider integration pending</span></nav>
 <section className="stats"><div className="stat"><span className="muted">Received (filtered)</span><strong>{money(data.summary?.received)}</strong><span className="muted">{Number(data.summary?.transactions||0)} transactions</span></div><div className="stat"><span className="muted">Outstanding Due</span><strong>{money(data.due?.due)}</strong><span className="muted">Across unpaid / partial invoices</span></div><div className="stat"><span className="muted">Collection Records</span><strong>{Number(data.total||0).toLocaleString("en-BD")}</strong><span className="muted">Filtered ledger entries</span></div></section>
 <div className="layout">
 <section className="panel"><h2>Collection History</h2>
 <Form method="get" action="/billing/collections" className="filters">
 <select name="period" defaultValue={data.period} aria-label="Collection period"><option value="daily">Daily</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option><option value="custom">Custom date range</option></select>
 {data.period==="daily"?<input type="date" name="period_value" aria-label="Collection day" defaultValue={data.periodValue||data.to||data.from||new Date().toISOString().slice(0,10)}/>:data.period==="monthly"?<input type="month" name="period_value" aria-label="Collection month" defaultValue={data.periodValue||data.to?.slice(0,7)||new Date().toISOString().slice(0,7)}/>:data.period==="yearly"?<input type="number" name="period_value" aria-label="Collection year" min="2000" max="2100" placeholder="YYYY" defaultValue={data.periodValue||data.to?.slice(0,4)||new Date().getFullYear()}/>:<><input type="date" name="from" aria-label="From date" defaultValue={data.from}/><input type="date" name="to" aria-label="To date" defaultValue={data.to}/></>}
 <select name="zone" defaultValue={data.zone} aria-label="Zone"><option value="">All Zones</option>{data.zones.map((z:any)=><option key={z.id} value={z.id}>{z.name}</option>)}</select>
 <select name="received_by" defaultValue={data.receivedBy}><option value="">All Received By</option>{data.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select>
 <select name="approved_by" defaultValue={data.approvedBy}><option value="">All Approved By</option>{data.staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select>
 <select name="status" defaultValue={data.status}><option value="">All statuses</option><option value="completed">Completed</option><option value="pending">Pending</option><option value="failed">Failed</option><option value="refunded">Refunded</option></select>
 <select name="method" defaultValue={data.method}><option value="">All payment methods</option><option value="cash">Cash</option><option value="bank">Bank</option><option value="bkash">bKash</option><option value="nagad">Nagad</option><option value="other">Other</option></select>
 <input name="q" defaultValue={data.q} placeholder="Search Customer Code, PPPoE, name, mobile, invoice, reference"/>
 <button type="submit">Apply Filters</button>
 </Form>
 <div className="method-summary" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:8,margin:"12px 0"}}>{(data.methodTotals||[]).map((m:any)=><div key={m.method} className="stat" style={{padding:10}}><span className="muted">{String(m.method||"other").toUpperCase()} · {m.transactions} tx</span><strong style={{fontSize:16}}>{money(m.received)}</strong></div>)}</div>
 <div className="actions"><button className="receive-cta" type="button" onClick={()=>{setCustomerQuery("");setCustomerModal(true);}}>＋ Receive Bill</button><button className="export-action" type="button" onClick={exportCsv}>Generate CSV (current page)</button><button className="export-action" type="button" onClick={()=>window.print()}>Print / Save PDF</button></div>
 <div className="tablewrap"><table><thead><tr><th>Date</th><th>Customer Code</th><th>PPPoE Username</th><th>Customer Name</th><th>Zone</th><th>Mobile No.</th><th>Note / Remarks</th><th>Monthly Bill</th><th>Received</th><th>Balance Due</th><th>Payment Method</th><th>Received By</th><th>Approved By</th><th>Status</th></tr></thead><tbody>{data.payments?.map((p:any)=><tr key={p.id}><td>{p.payment_date}</td><td><b>{p.client_code||"—"}</b></td><td>{p.username||"—"}</td><td>{p.customer_name||"—"}</td><td>{p.zone_name||"—"}</td><td>{p.customer_phone||"—"}</td><td>{p.notes||p.reference||"—"}</td><td>{money(p.monthly_bill)}</td><td>{money(p.amount)}</td><td>{p.balance_due==null?"—":money(p.balance_due)}</td><td>{p.payment_method||"—"}</td><td>{p.received_by_name||"—"}</td><td>{p.approved_by_name||"—"}</td><td><span className={"status "+(p.payment_status==="pending"?"pending":"")}>{p.payment_status||"completed"}</span></td></tr>)}</tbody></table>{!data.payments?.length&&<p className="muted" style={{textAlign:"center",padding:20}}>No collection records found.</p>}</div>
 <div className="pages"><span>Showing {data.total?((data.page-1)*PAGE_SIZE+1):0}–{Math.min(data.page*PAGE_SIZE,data.total)} of {data.total} records · Page {data.page} of {data.pages}</span><span><a href={pageUrl(Math.max(1,data.page-1))}>Previous</a> <a href={pageUrl(Math.min(data.pages,data.page+1))}>Next</a></span></div>
 </section></div>
 {customerModal&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label="Bill Receive" onClick={e=>{if(e.target===e.currentTarget)setCustomerModal(false);}}><div className="customer-dialog"><div className="modal-head"><h2 style={{margin:0}}>Bill Receive</h2><button type="button" onClick={()=>setCustomerModal(false)} aria-label="Close">✕</button></div>
 <p className="muted">Search by Customer Code, customer name or mobile number.</p>
 <label>Search Customer</label><input autoFocus value={customerQuery} onChange={e=>{setCustomerQuery(e.target.value);setSelectedCustomer(null);setInvoiceId("");setAmount("");}} placeholder="Enter Customer Code / Name / Mobile" aria-label="Search customer"/>
 {customerLoading&&<p className="muted">Searching customers…</p>}
 {!customerLoading&&customerQuery.trim().length>=2&&customerResults.length===0&&<p className="muted">No customer found. Try another code, name or mobile.</p>}
 {customerResults.map((customer:any)=><button type="button" className="customer-result" key={customer.id} onClick={()=>{setSelectedCustomer(customer);setInvoiceId("");setAmount("");}}><strong>{customer.name}</strong><span>Code: {customer.client_code||"—"} · ID: {customer.id} · Mobile: {customer.phone||"—"}</span><span>PPPoE: {customer.username||"—"} · Package: {customer.package_name||"—"} · Status: {customer.status||"—"}</span></button>)}
 {customerQuery.trim().length<2&&<p className="muted">Enter at least 2 characters to search.</p>}
 {selectedCustomer&&<div className="customer-selected"><b>Selected Customer: {selectedCustomer.name}</b><br/>Customer Code: {selectedCustomer.client_code||"—"} · ID: {selectedCustomer.id}<br/>Mobile: {selectedCustomer.phone||"—"} · PPPoE: {selectedCustomer.username||"—"}<br/>Package: {selectedCustomer.package_name||"—"} · Monthly Bill: {money(selectedCustomer.monthly_bill)}</div>}
 {selectedCustomer&&<><h3 style={{fontSize:15,margin:"16px 0 8px"}}>Payment Details</h3><form onSubmit={submit}><label>Customer *</label><button type="button" style={{width:"100%",background:"#fff",color:"#1d4ed8",border:"1px solid #1d4ed8",textAlign:"left"}} onClick={()=>{setCustomerQuery("");setCustomerModal(true);}}>⌕ {selectedCustomer?selectedCustomer.name+" · "+(selectedCustomer.client_code||"No Code"):"Search Customer Code / Name / Mobile"}</button>
 {selectedCustomer&&<div className="customer-selected"><b>{selectedCustomer.name}</b><br/>Customer Code: {selectedCustomer.client_code||"—"} · ID: {selectedCustomer.id}<br/>Mobile: {selectedCustomer.phone||"—"} · PPPoE: {selectedCustomer.username||"—"}<br/>Package: {selectedCustomer.package_name||"—"} · Monthly Bill: {money(selectedCustomer.monthly_bill)}<button type="button" onClick={()=>{setSelectedCustomer(null);setInvoiceId("");setAmount("");}} style={{marginTop:8,padding:"6px 10px",fontSize:12}}>Change Customer</button></div>}
 <label>Invoice *</label><select required disabled={!selectedCustomer||customerInvoices.length===0} value={invoiceId} onChange={e=>{setInvoiceId(e.target.value);const inv=customerInvoices.find((x:any)=>String(x.id)===e.target.value);if(inv)setAmount(String(Math.max(0,Number(inv.amount)-Number(inv.received||0)).toFixed(2)));}}><option value="">{!selectedCustomer?"Select customer first":customerInvoices.length?"Select outstanding invoice":"No outstanding invoice for this customer"}</option>{customerInvoices.map((i:any)=><option key={i.id} value={i.id}>{i.invoice_number} · Due {money(Number(i.amount)-Number(i.received||0))}</option>)}</select>
 {selected&&<p className="muted">Customer: {selected.customer_name} · {selected.customer_phone}<br/>Customer Code: {selected.client_code||"—"} · PPPoE: {selected.username||"—"}<br/>Invoice total: {money(selected.amount)} · Already received: {money(selected.received)}</p>}
 <label>Received amount (BDT) *</label><input type="number" min="0.01" max="100000000" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)}/>
 <label>Payment method *</label><select value={method} onChange={e=>setMethod(e.target.value)}><option value="cash">Cash</option><option value="bank">Bank</option><option value="bkash">bKash</option><option value="nagad">Nagad</option><option value="other">Other</option></select>
 <label>Transaction / Reference</label><input value={reference} onChange={e=>setReference(e.target.value)} maxLength={100} placeholder="Optional receipt or transaction reference"/>
 <label>Note / Remarks</label><textarea rows={3} maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)}/>
 <button type="submit" disabled={fetcher.state!=="idle"||!invoiceId||!amount}>{fetcher.state!=="idle"?"Saving...":"Receive Bill"}</button></form></>}
 {notice&&<div className="notice" role="status">{notice}</div>}
 </div></div>}
 </main>;
}
