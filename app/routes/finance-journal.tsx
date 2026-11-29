import {authorizeExport,markCsv} from "../lib/export-guard.server";
import {featureEnabled} from "../lib/enterprise-controls.server";
import {Form,Link,useActionData,useLoaderData} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
const kinds=["income","expense","vendor_invoice","vendor_payment","output_increase","input_increase"] as const;
const labels=["Income received","Paid expense","Vendor invoice","Vendor payment","Output tax adjustment","Input tax adjustment"];
async function access(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});if(!actor||!hasPermission(actor,"finance.journal.manage")||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first())throw new Response("Installation finance permission required",{status:actor?403:401});
 return {actor,tenant:await installationTenant(env)};
}
type Row={id:number;reference:string;posted_on:string;kind:string;counterparty:string;net_minor:number;vat_minor:number;sd_minor:number;return_note:string|null};
const money=(n:number)=>(n/100).toFixed(2);
function csv(rows:(string|number|null)[][]){
 return rows.map(r=>r.map(v=>{const s=String(v??"");return '"'+(/^[\s]*[=+@-]/.test(s)&&typeof v!=="number"?"'":"")+s.replaceAll('"','""')+'"'}).join(",")).join("\r\n");
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await access(env,request),u=new URL(request.url),month=u.searchParams.get("month")||new Date().toISOString().slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Response("Invalid month",{status:400});
 const bind=[tenant,month],where=" WHERE v.tenant_id=? AND substr(v.posted_on,1,7)=? ";
 const [vouchers,totals,vat,payables,cash]=await Promise.all([
 env.DB.prepare("SELECT v.* FROM accounting_vouchers v"+where+"ORDER BY v.posted_on DESC,v.id DESC LIMIT 250").bind(...bind).all<Row>(),
 env.DB.prepare("SELECT p.account,sum(p.amount_minor) amount FROM accounting_postings p JOIN accounting_vouchers v ON v.id=p.voucher_id"+where+"GROUP BY p.account").bind(...bind).all<{account:string;amount:number}>(),
 env.DB.prepare("SELECT v.kind,v.return_note,sum(v.net_minor) base,sum(v.vat_minor) vat,sum(v.sd_minor) sd,count(*) documents FROM accounting_vouchers v"+where+"AND v.return_note IS NOT NULL GROUP BY v.kind,v.return_note ORDER BY v.kind,v.return_note").bind(...bind).all<{kind:string;return_note:string;base:number;vat:number;sd:number;documents:number}>(),
 env.DB.prepare("SELECT v.id,v.reference,v.counterparty,v.net_minor+v.vat_minor+v.sd_minor-coalesce(sum(p.net_minor),0) balance FROM accounting_vouchers v LEFT JOIN accounting_vouchers p ON p.vendor_invoice=v.id AND p.tenant_id=v.tenant_id WHERE v.kind='vendor_invoice' AND v.tenant_id=? GROUP BY v.id HAVING balance>0 ORDER BY v.id DESC LIMIT 1000").bind(tenant).all<{id:number;reference:string;counterparty:string;balance:number}>(),
 env.DB.prepare("SELECT e.id,e.direction,e.reference_id,e.amount,e.entry_type FROM finance_ledger_entries e WHERE e.currency='BDT' AND substr(e.created_at,1,7)=? AND NOT EXISTS(SELECT 1 FROM accounting_vouchers v WHERE v.tenant_id=? AND v.source_entry=e.id) ORDER BY e.id DESC LIMIT 250").bind(month,tenant).all<{id:number;direction:string;reference_id:string;amount:number;entry_type:string}>()]);
 const handoverEnabled=await featureEnabled(env,"cash_handover");
 const handovers=handoverEnabled?(await env.DB.prepare(`SELECT p.id,s.name collector,ROUND((p.amount+coalesce(p.advance_amount,0))*100) expected,
   h.received_minor,h.note,h.accepted_at,a.name accepted_by FROM payments p JOIN staff s ON s.id=coalesce(p.received_by,p.entry_by)
   LEFT JOIN collector_cash_handovers h ON h.payment_id=p.id AND h.tenant_id=? LEFT JOIN staff a ON a.id=h.accepted_by
   WHERE p.payment_status='completed' AND lower(p.payment_method)='cash' AND substr(p.payment_date,1,7)=?
   ORDER BY p.id DESC LIMIT 300`).bind(tenant,month).all<{id:number;collector:string;expected:number;received_minor:number|null;note:string|null;accepted_at:string|null;accepted_by:string|null}>()).results:null;
 const result={month,handovers,vouchers:vouchers.results,totals:totals.results,vat:vat.results,payables:payables.results,cash:cash.results};
 if(u.searchParams.get("format")==="csv"){
 const fingerprint=await authorizeExport(env,actor,"finance.journal");
 const rows=[["Period","Voucher class","Mushak 9.1 note","Taxable value BDT","SD BDT","VAT BDT","Documents"],...result.vat.map(v=>[month,v.kind,v.return_note,money(v.base),money(v.sd),money(v.vat),v.documents])];
 return new Response("\uFEFF"+markCsv(csv(rows),fingerprint),{headers:{"X-ERP-Document":fingerprint,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="mushak-9.1-workpaper-'+month+'.csv"',"Cache-Control":"no-store"}});
 }
 return result;
}
function minor(s:unknown){const val=String(s||"0").trim();if(!/^\d{1,9}(\.\d{1,2})?$/.test(val))throw new Response("Invalid BDT amount",{status:400});const [n,f=""]=val.split(".");return Number(n)*100+Number(f.padEnd(2,"0"))}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{actor,tenant}=await access(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),kind=String(f.get("kind")),ref=String(f.get("ref")||"").trim(),date=String(f.get("date")),customer=String(f.get("party")||"").trim(),note=String(f.get("note")||"").trim()||null;
 if(kind==="cash_handover"){
  if(!await featureEnabled(env,"cash_handover"))throw new Response("Feature unavailable",{status:404});
  const id=Number(f.get("payment_id")),value=String(f.get("received")||""),reason=String(f.get("mismatch_note")||"").trim();
  if(!Number.isSafeInteger(id)||id<1||!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)||reason.length>500)throw new Response("Invalid receipt",{status:400});
  const received=Math.round(Number(value)*100);
  const result=await env.DB.prepare(`INSERT INTO collector_cash_handovers(tenant_id,payment_id,collector_id,accepted_by,expected_minor,received_minor,note)
   SELECT ?,p.id,coalesce(p.received_by,p.entry_by),?,ROUND((p.amount+coalesce(p.advance_amount,0))*100),?,?
   FROM payments p WHERE p.id=? AND p.payment_status='completed' AND lower(p.payment_method)='cash' AND coalesce(p.received_by,p.entry_by)<>?
   AND ROUND((p.amount+coalesce(p.advance_amount,0))*100)>0 AND (ROUND((p.amount+coalesce(p.advance_amount,0))*100)=? OR length(?)>0)
   ON CONFLICT(tenant_id,payment_id) DO NOTHING`).bind(tenant,actor.staffId,received,reason,id,actor.staffId,received,reason).run();
  return {message:result.meta.changes?"Cash handover recorded.":"No handover posted. Check the payment, collector, discrepancy note and prior receipt."};
 }

 const net=minor(f.get("net")),vat=minor(f.get("vat")),sd=minor(f.get("sd")),source=Number(f.get("source")||0)||null,invoice=kind==="vendor_payment"?Number(f.get("invoice")):null;
 if(!kinds.some(k=>k===kind)||!ref||ref.length>80||typeof customer!=="string"||!customer||customer.length>140||!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||net+vat+sd===0||note&&note.length>45||(vat+sd>0&&!note)||(kind==="vendor_payment"&&(vat+sd>0||note||!invoice))||kind.endsWith("_increase")&&(net||source))throw new Response("Invalid voucher or missing return note",{status:400});
 if(source){
  const entry=await env.DB.prepare("SELECT amount,direction FROM finance_ledger_entries WHERE id=? AND currency='BDT' AND substr(created_at,1,10)=?").bind(source,date).first<{amount:number;direction:string}>();
  if(!entry||kind==="vendor_invoice"||Math.round(entry.amount*100)!==net+vat+sd||entry.direction!==(kind==="income"?"in":"out"))throw new Response("Cash evidence and voucher must match",{status:409});
 }
 const args=[tenant,ref,date,kind,customer,net,vat,sd,note,source,invoice,actor.staffId];
 try{await env.DB.prepare("INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,return_note,source_entry,vendor_invoice,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(...args).run()}catch(e){if(/UNIQUE|vendor payment exceeds|FOREIGN KEY/i.test(String(e)))return {message:"Check the unique reference, source posting and vendor balance."};throw e}
 return {message:"Balanced voucher posted"};
}
import "../components/expired-portal.css";
export default function Journal(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),[kind,setKind]=useState<string>("expense"),[selected,select]=useState("");
 const account=(key:string)=>d.totals.find(v=>v.account===key)?.amount||0;
 const revenue=-account("revenue"),expense=account("expense"),paying=kind==="vendor_payment",adjust=kind.endsWith("_increase");
 return <main className="support-workspace"><h1>Accounting journal</h1><Form method="get"><label>Financial period <input name="month" type="month" defaultValue={d.month}/></label><button>View period</button></Form>
 {d.handovers&&<section><h2>Collector cash handover / কালেক্টরের নগদ জমা</h2><p>Record cash counted against each approved receipt. A different staff member must accept the handover.</p>
 <table><thead><tr>{["Receipt","Collector","Expected","Accepted","Received by"].map(v=><th key={v}>{v}</th>)}</tr></thead><tbody>{d.handovers.map(r=><tr key={r.id}><td>{r.id}</td><td>{r.collector}</td><td>{money(r.expected)}</td><td>{r.received_minor===null?<Form method="post">
 <input type="hidden" name="kind" value="cash_handover"/><input type="hidden" name="payment_id" value={r.id}/><input aria-label="Counted amount" name="received" type="number" step=".01" min="0" required/>
 <input aria-label="Reason for difference" name="mismatch_note" placeholder="Reason for difference" maxLength={500}/><button>Accept cash</button></Form>:money(r.received_minor)}</td><td>{r.accepted_by} {r.note}</td></tr>)}</tbody></table></section>}
 <section><h2>Profit &amp; loss · BDT</h2><p>Recognized revenue {money(revenue)} · Expenses {money(expense)} · Net {money(revenue-expense)}</p><p>Cash movement {money(account("cash"))} · Output VAT {money(-account("vat_output"))} · Eligible input VAT {money(account("vat_input"))}</p></section>
 <details><summary>Post voucher</summary><Form method="post" className="expired-grid"><label>Voucher<select name="kind" value={kind} onChange={e=>setKind(e.target.value)}>{kinds.map((k,i)=><option key={k} value={k}>{labels[i]}</option>)}</select></label><label>Date<input type="date" name="date" required/></label><label>Document reference<input name="ref" required/></label>{paying&&<label>Outstanding vendor invoice<select name="invoice" required value={selected} onChange={e=>select(e.target.value)}><option value="">Select invoice</option>{d.payables.map(p=><option value={p.id} key={p.id}>{p.reference} · {p.counterparty} · {money(p.balance)}</option>)}</select></label>}
 <label>Counterparty{paying?<input name="party" readOnly value={d.payables.find(p=>String(p.id)===selected)?.counterparty||""}/>:<input name="party" required/>}</label>{!adjust&&<label>{paying?"Payment":"Net value"} (BDT)<input type="number" min="0" step=".01" name="net" required/></label>}
 {!paying&&<><label>VAT (BDT)<input type="number" min="0" step=".01" name="vat"/></label><label>SD (BDT)<input type="number" min="0" step=".01" name="sd"/></label><label>Mushak 9.1 note / sub-form<input name="note" maxLength={45}/></label></>}
 {!adjust&&kind!=="vendor_invoice"&&<label>Existing cash evidence<select name="source"><option value="">Separate documented transaction</option>{d.cash.filter(c=>c.direction===(kind==="income"?"in":"out")).map(c=><option key={c.id} value={c.id}>#{c.id} · {c.reference_id} · {c.amount}</option>)}</select></label>}<button>Post voucher</button></Form></details>{result&&<p role="status">{result.message}</p>}
 <section><h2>Mushak 9.1 workpaper</h2><p>Use the applicable NBR return notes and eligible input amounts from the source documents. Review unmapped vouchers and any opening balances before filing.</p><Link to={"?month="+d.month+"&format=csv"} reloadDocument>Download VAT workpaper (CSV)</Link></section>
 <table><caption>Recent journal vouchers in the selected period</caption><thead><tr>{["Date","Reference","Party","Type","Net","VAT","SD","Return note"].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{d.vouchers.map(v=><tr key={v.id}><td>{v.posted_on}</td><td>{v.reference}</td><td>{v.counterparty}</td><td>{v.kind}</td><td>{money(v.net_minor)}</td><td>{money(v.vat_minor)}</td><td>{money(v.sd_minor)}</td><td>{v.return_note||"—"}</td></tr>)}</tbody></table></main>
}
