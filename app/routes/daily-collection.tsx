import { Form, useFetcher, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";

const money=(v:unknown)=>"৳"+Number(v||0).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
export async function loader({context,request}:LoaderFunctionArgs){
 const db=(context.cloudflare.env as Env).DB;
 const url=new URL(request.url);
 const rawPage=url.searchParams.get("page")||"1";
 const page=Math.max(1,Number.parseInt(rawPage,10)||1);
 const from=(url.searchParams.get("from")||"").slice(0,10);
 const to=(url.searchParams.get("to")||"").slice(0,10);
 const method=(url.searchParams.get("method")||"").toLowerCase();
 const q=(url.searchParams.get("q")||"").trim().slice(0,80);
 const where:string[]=[]; const args:(string|number)[]=[];
 if(from && /^\\d{4}-\\d{2}-\\d{2}$/.test(from)){where.push("date(p.payment_date)>=date(?)");args.push(from);}
 if(to && /^\\d{4}-\\d{2}-\\d{2}$/.test(to)){where.push("date(p.payment_date)<=date(?)");args.push(to);}
 if(["cash","bank","bkash","nagad","other"].includes(method)){where.push("lower(p.payment_method)=?");args.push(method);}
 if(q){where.push("(c.name LIKE ? OR c.phone LIKE ? OR i.invoice_number LIKE ? OR p.reference LIKE ? OR p.transaction_id LIKE ?)");args.push(...Array(5).fill("%"+q+"%"));}
 const clause=where.length?"WHERE "+where.join(" AND "):"";
 const count=await db.prepare(`SELECT COUNT(*) AS total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause}`).bind(...args).first<{total:number}>();
 const total=Number(count?.total||0); const pages=Math.max(1,Math.ceil(total/25)); const current=Math.min(page,pages);
 const {results:payments}=await db.prepare(`SELECT p.id,p.invoice_id,p.customer_id,p.amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.payment_status,p.notes,c.name AS customer_name,c.phone AS customer_phone,i.invoice_number FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause} ORDER BY p.payment_date DESC,p.id DESC LIMIT 25 OFFSET ?`).bind(...args,(current-1)*25).all();
 const summary=await db.prepare("SELECT COUNT(*) AS transactions,COALESCE(SUM(amount),0) AS collected FROM payments WHERE date(payment_date)=date('now')").first();
 const {results:invoices}=await db.prepare(`SELECT i.id,i.invoice_number,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=i.id),0) AS received FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status IN ('unpaid','partial','overdue') ORDER BY i.due_date ASC,i.id DESC LIMIT 500`).all();
 return {payments,invoices,summary,total,page:current,pages,from,to,method,q};
}
export default function DailyCollection(){
 const data=useLoaderData<typeof loader>() as any;
 const fetcher=useFetcher<any>();
 const revalidator=useRevalidator();
 const [invoiceId,setInvoiceId]=useState("");
 const [amount,setAmount]=useState("");
 const [method,setMethod]=useState("cash");
 const [reference,setReference]=useState("");
 const [notes,setNotes]=useState("");
 const [notice,setNotice]=useState("");
 const selected=data.invoices?.find((x:any)=>String(x.id)===invoiceId);
 useEffect(()=>{if(fetcher.data){setNotice(fetcher.data.success?("Payment saved. Remaining due: "+money(fetcher.data.remaining)):fetcher.data.error||"Payment failed");if(fetcher.data.success){setInvoiceId("");setAmount("");setReference("");setNotes("");revalidator.revalidate();}}},[fetcher.data]);
 const submit=(e:React.FormEvent<HTMLFormElement>)=>{e.preventDefault();setNotice("");fetcher.submit({invoice_id:Number(invoiceId),amount:Number(amount),payment_method:method,reference,notes},{method:"post",action:"/api/payments",encType:"application/json"});};
 const pages=data.pages||1;
 return <main className="collection">
 <style>{`
 .collection{color:#1e293b}.collection h1{font-size:24px;margin:0}.collection .muted{font-size:12px;color:#64748b}.collection .head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:18px}.collection .stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:16px 0}.collection .stat,.collection .panel{background:white;border:1px solid #e2e8f0;border-radius:10px;padding:15px}.collection .stat strong{display:block;font-size:22px;margin-top:5px}.collection .layout{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;align-items:start}.collection h2{font-size:16px;margin:0 0 12px}.collection label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.collection input,.collection select,.collection textarea{box-sizing:border-box;width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#1e293b}.collection button{border:0;border-radius:7px;padding:10px 13px;background:#1e3a5f;color:#fff;font-weight:700}.collection form button[type=submit]{width:100%;margin-top:14px;background:#1d4ed8}.collection .filters{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.collection .filters input{min-width:120px;flex:1}.collection .filters select{width:auto}.collection .tablewrap{overflow:auto}.collection table{border-collapse:collapse;width:100%;min-width:700px;font-size:12px}.collection th{background:#173b55;color:white;text-align:left;padding:10px}.collection td{padding:10px;border-bottom:1px solid #edf0f4}.collection .notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:7px;font-size:12px;margin-top:10px}.collection .pages{display:flex;justify-content:space-between;margin-top:12px;font-size:12px}.collection .pages a{padding:7px;border:1px solid #cbd5e1;border-radius:6px}@media(max-width:850px){.collection .layout{grid-template-columns:1fr}}@media(max-width:500px){.collection .stats{grid-template-columns:1fr}}
 `}</style>
 <header className="head"><div><h1>Daily Bill Collection</h1><div className="muted">Manual collection ledger · verified gateway payments remain separate</div></div><a href="/billing">← Billing List</a></header>
 <section className="stats"><div className="stat"><span className="muted">Today's collected</span><strong>{money(data.summary?.collected)}</strong><span className="muted">{Number(data.summary?.transactions||0)} transactions today</span></div><div className="stat"><span className="muted">Payment records</span><strong>{Number(data.total||0).toLocaleString("en-BD")}</strong><span className="muted">Filtered ledger entries</span></div></section>
 <div className="layout">
 <section className="panel"><h2>Receive Bill</h2><div className="muted">Record cash, bank or mobile financial service collection against an invoice.</div>
 <form onSubmit={submit}><label>Invoice / Customer *</label><select required value={invoiceId} onChange={e=>{setInvoiceId(e.target.value);const inv=data.invoices.find((x:any)=>String(x.id)===e.target.value);if(inv)setAmount(String(Math.max(0,Number(inv.amount)-Number(inv.received||0)).toFixed(2)));}}><option value="">Select outstanding invoice</option>{data.invoices.map((i:any)=><option key={i.id} value={i.id}>{i.invoice_number} · {i.customer_name} · Due {money(Number(i.amount)-Number(i.received||0))}</option>)}</select>
 {selected&&<p className="muted">Customer: {selected.customer_name} · {selected.customer_phone}<br/>Invoice total: {money(selected.amount)} · Already received: {money(selected.received)}</p>}
 <label>Received amount (BDT) *</label><input type="number" min="0.01" max="100000000" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)}/>
 <label>Payment method *</label><select value={method} onChange={e=>setMethod(e.target.value)}><option value="cash">Cash</option><option value="bank">Bank</option><option value="bkash">bKash</option><option value="nagad">Nagad</option><option value="other">Other</option></select>
 <label>Transaction / Reference</label><input value={reference} onChange={e=>setReference(e.target.value)} maxLength={100} placeholder="Optional receipt or transaction reference"/>
 <label>Note / Remarks</label><textarea rows={3} maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)} />
 <button type="submit" disabled={fetcher.state!=="idle"||!invoiceId||!amount}>{fetcher.state!=="idle"?"Saving...":"Receive Bill"}</button></form>
 {notice&&<div className="notice" role="status">{notice}</div>}
 </section>
 <section className="panel"><h2>Collection History</h2><Form method="get" action="/billing/collections" className="filters"><input type="date" name="from" defaultValue={data.from}/><input type="date" name="to" defaultValue={data.to}/><select name="method" defaultValue={data.method}><option value="">All methods</option><option value="cash">Cash</option><option value="bank">Bank</option><option value="bkash">bKash</option><option value="nagad">Nagad</option><option value="other">Other</option></select><input name="q" defaultValue={data.q} placeholder="Customer, invoice, reference"/><button>Filter</button></Form>
 <div className="tablewrap"><table><thead><tr><th>Date</th><th>Receipt / Ref</th><th>Customer</th><th>Invoice</th><th>Amount</th><th>Method</th><th>Status</th></tr></thead><tbody>{data.payments?.map((p:any)=><tr key={p.id}><td>{p.payment_date}</td><td>{p.reference||p.transaction_id||("RCPT-"+p.id)}</td><td>{p.customer_name}<div className="muted">{p.customer_phone}</div></td><td>{p.invoice_number}</td><td>{money(p.amount)}</td><td>{p.payment_method}</td><td>{p.payment_status}</td></tr>)}</tbody></table>{!data.payments?.length&&<p className="muted" style={{textAlign:"center",padding:20}}>No collection records found.</p>}</div>
 <div className="pages"><span>Page {data.page} of {pages} · {data.total} records</span><span><a href={"?page="+Math.max(1,data.page-1)}>Previous</a> <a href={"?page="+Math.min(pages,data.page+1)}>Next</a></span></div>
 </section></div></main>;
}
