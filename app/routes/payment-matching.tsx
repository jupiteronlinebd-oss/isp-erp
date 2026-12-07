import {useEffect,useState} from "react";
import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import {getStaffSession,type AuthEnv} from "../lib/auth.server";
import {canPreviewPaymentStatement,type StatementPreview} from "../lib/payment-statement.server";
import {statementMaxBytes,statementMaxRows} from "../lib/payment-statement";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
 const canPreviewStatement=staff?await canPreviewPaymentStatement(env,staff).catch(()=>false):false;
 return Response.json({canPreviewStatement},{headers:{"Cache-Control":"private, no-store"}});
}

const statementLabels={invalid:"Invalid row",duplicate_file:"Repeated in this CSV",duplicate_recorded:"Already recorded",gateway_denied:"Gateway not allowed",exact_reference:"Exact reference · verify receipt",reference_review:"Extracted reference · review required",phone_review:"Payer phone hint · review required",unmatched:"No customer match",ambiguous_reference:"Multiple or ambiguous references"};
const amountText=(minor:number)=>(minor/100).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});

function StatementPreviewPanel(){
 const {t}=useUiLanguage();
 const [csv,setCsv]=useState(""),[preview,setPreview]=useState<StatementPreview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function load(page=1){
  setBusy(true);setError("");
  try{
   const response=await fetch("/api/unmatched-payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({intent:"preview_statement",csv,page})});
   const data=await response.json() as {success?:boolean;error?:string;preview?:StatementPreview};
   if(!response.ok||!data.success||!data.preview)throw Error(data.error||"Statement preview unavailable.");
   setPreview(data.preview);
  }catch(e){setPreview(null);setError(e instanceof Error?e.message:"Statement preview unavailable.");}
  finally{setBusy(false);}
 }
 return <section data-section-key="payment-statement-preview" style={{border:"1px solid #8885",borderRadius:12,padding:14,marginBottom:20,minWidth:0}}>
  <h2>{t("Merchant Statement Preview")}</h2>
  <p>{t("Upload a bKash PayBill, bKash Webhook, or Nagad PayBill CSV to check transaction references and customer matches. This preview does not record or settle payments.")}</p>
  <p style={{fontSize:13}}>{t("Up to 100 rows, 128 KiB. Amounts are BDT. Extracted references and payer phones are review hints; verify the merchant receipt before using the existing payment entry and approval workflow.")}</p>
  <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
   <label style={{minWidth:0,maxWidth:"100%"}}>{t("Statement CSV")}<input data-field-key="payment-statement-csv" aria-label="Statement CSV" type="file" accept=".csv,text/csv" disabled={busy} style={{display:"block",maxWidth:"100%"}} onChange={async e=>{
    const file=e.currentTarget.files?.[0];setCsv("");setPreview(null);setError("");if(!file)return;
    if(file.size>statementMaxBytes){setError("Upload a CSV no larger than 128 KiB.");return;}
    try{setCsv(await file.text());}catch{setError("Could not read the selected CSV.");}
   }}/></label>
   <button type="button" data-field-key="payment-statement-check" disabled={busy||!csv} onClick={()=>load()}>{t(busy?"Checking statement…":"Preview statement")}</button>
  </div>
  {error&&<p role="alert">{t(error)}</p>}
  {preview&&<div aria-live="polite" style={{minWidth:0}}>
   <p>{t("Verification pending · no payment recorded")} · {preview.totalRows}/{statementMaxRows} {t("rows")} · {t("Page")} {preview.page}/{preview.pages}</p>
   {preview.rows.map(item=><article key={item.rowNumber} style={{padding:"12px 0",borderTop:"1px solid #8885",display:"grid",gap:6,overflowWrap:"anywhere"}}>
    <b>{t("Row")} {item.rowNumber} · {item.row?.transactionId||t("Invalid transaction")}</b>
    <span>{t(statementLabels[item.status])}{item.row?" · "+item.row.channel+" · ৳"+amountText(item.row.amountMinor):""}</span>
    {item.errors.length>0&&<span role="note">{item.errors.map(message=>t(message)).join(" ")}</span>}
    {item.row&&<span>{t("Source reference")}: {item.row.reference||"—"} · {t("Payer")}: {item.row.payerPhone||"—"}</span>}
    {item.customerCode&&<span>{t("Customer Code")}: {item.customerCode}{item.hint?" · "+t("Extracted hint")+": "+item.hint:""}</span>}
    {item.allocation&&<details><summary>{t("Oldest invoice allocation preview")}</summary>
     {item.allocation.allocations.length?item.allocation.allocations.map(invoice=><p key={invoice.invoiceId}>{invoice.invoiceNumber} · ৳{amountText(invoice.amountMinor)} · {t("Remaining")}: ৳{amountText(invoice.remainingMinor)}</p>):<p>{t("No eligible outstanding invoice.")}</p>}
     {item.allocation.unallocatedMinor>0&&<p>{t("Unallocated amount")}: ৳{amountText(item.allocation.unallocatedMinor)}</p>}
     <p>{t("Each row previews current invoice balances independently. Other rows in this file do not reserve amounts.")}</p>
     <p>{t("These amounts are a preview. Invoice balances are checked again during payment entry.")}</p>
    </details>}
    {item.allocationUnavailable&&<span>{t("More than 100 eligible invoices. Review this customer separately.")}</span>}
   </article>)}
   {preview.pages>1&&<nav aria-label="Statement preview pages" style={{display:"flex",gap:8,flexWrap:"wrap"}}>
    <button type="button" disabled={busy||preview.page<=1} onClick={()=>load(preview.page-1)}>{t("Previous")}</button>
    <button type="button" disabled={busy||preview.page>=preview.pages} onClick={()=>load(preview.page+1)}>{t("Next")}</button>
   </nav>}
  </div>}
 </section>;
}

export default function PaymentMatching(){
 const {t}=useUiLanguage();
 const {canPreviewStatement}=useLoaderData<{canPreviewStatement:boolean}>();
 const [rows,setRows]=useState<any[]>([]);const [reviews,setReviews]=useState<any[]>([]);const [status,setStatus]=useState("unmatched");const [invoiceIds,setInvoiceIds]=useState<Record<number,string>>({});const [paymentId,setPaymentId]=useState("");const [targetInvoiceId,setTargetInvoiceId]=useState("");const [reason,setReason]=useState("");const [notice,setNotice]=useState("");const [busy,setBusy]=useState(false);
 const load=async()=>{try{const r=await fetch("/api/unmatched-payments?status="+status,{credentials:"same-origin",cache:"no-store"});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(!r.ok||!j.success)throw new Error(j.error||"Could not load unmatched payments");setRows(j.data||[])}catch(e){setNotice(e instanceof Error?e.message:"Could not load")}};
 const loadReviews=async()=>{try{const r=await fetch("/api/payment-reassignment-approvals",{credentials:"same-origin",cache:"no-store"});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(r.ok&&j.success)setReviews(j.data||[])}catch{}};
 useEffect(()=>{load();loadReviews()},[status]);
 const assign=async(id:number)=>{setBusy(true);setNotice("");try{const r=await fetch("/api/unmatched-payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({unmatched_payment_id:id,invoice_id:Number(invoiceIds[id])})});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(!r.ok||!j.success)throw new Error(j.error||"Assignment failed");setNotice(j.message||"");await load()}catch(e){setNotice(e instanceof Error?e.message:"Assignment failed")}finally{setBusy(false)}};
 const decide=async(id:number,decision:"approve"|"reject")=>{setBusy(true);setNotice("");try{const r=await fetch("/api/payment-reassignment-approvals",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({request_id:id,decision})});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(!r.ok||!j.success)throw new Error(j.error||"Decision failed");setNotice(j.message||"");await loadReviews()}catch(e){setNotice(e instanceof Error?e.message:"Decision failed")}finally{setBusy(false)}};
 const request=async()=>{setBusy(true);setNotice("");try{const r=await fetch("/api/payment-reassignments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_id:Number(paymentId),target_invoice_id:Number(targetInvoiceId),reason})});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(!r.ok||!j.success)throw new Error(j.error||"Request failed");setNotice(j.message+" · "+j.request_number);setPaymentId("");setTargetInvoiceId("");setReason("")}catch(e){setNotice(e instanceof Error?e.message:"Request failed")}finally{setBusy(false)}};
 return <main style={{maxWidth:1100,margin:"24px auto",padding:16,color:"var(--color-text,inherit)"}}>
 <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}><div><h1>{t("Customer Payment Matching")}</h1><p>{t("Unmatched receipts and auditable payment reassignment")}</p></div><a href="/billing/collections">← Daily Bill Collection</a></header>
 <nav style={{display:"flex",gap:8,margin:"16px 0"}}><button onClick={()=>setStatus("unmatched")}>{t("Unmatched")}</button><button onClick={()=>setStatus("assigned_pending")}>{t("Assigned · Pending Approval")}</button></nav>
 {notice&&<p role="status" style={{padding:10,border:"1px solid #888",borderRadius:8}}>{notice}</p>}
 {canPreviewStatement&&<StatementPreviewPanel/>}
 <section style={{border:"1px solid #8885",borderRadius:12,padding:14,marginBottom:20}}><h2>{t("Unmatched Receipts")}</h2><p>Customer Code না মেলায় রাখা payment এখানে দেখা যাবে। Invoice-এ settlement হবে না যতক্ষণ না match করে Pending Approval-এ পাঠানো হয় এবং অনুমোদন হয়।</p>
 {rows.length===0?<p>{t("No records in this queue.")}</p>:rows.map(x=><article key={x.id} style={{padding:12,borderTop:"1px solid #8885",display:"grid",gap:8}}>
 <b>{x.receipt_number} · Customer Code: {x.entered_customer_code}</b><span>{x.payer_name||"Payer not provided"} · {x.payer_phone||"No payer mobile"} · {x.payment_method} · ৳{Number(x.amount).toLocaleString("en-BD")}</span><span>Reference: {x.transaction_reference||"—"} · Date: {x.payment_date}</span>
 {status==="unmatched"&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}><input aria-label="Target invoice ID" placeholder="Verified customer's Invoice ID" value={invoiceIds[x.id]||""} onChange={e=>setInvoiceIds(v=>({...v,[x.id]:e.target.value}))}/><button disabled={busy||!invoiceIds[x.id]} onClick={()=>assign(x.id)}>{t("Match → Pending Approval")}</button></div>}
 {status==="assigned_pending"&&<span>Assigned to customer #{x.assigned_customer_id}, invoice #{x.assigned_invoice_id}. Waiting for independent payment approval.</span>}
 </article>)}</section>
 <section style={{border:"1px solid #8885",borderRadius:12,padding:14,marginBottom:20}}><h2>{t("Pending Reassignment Reviews")}</h2>
 {reviews.length===0?<p>{t("No reassignment requests awaiting review.")}</p>:reviews.map((r:any)=><article key={r.id} style={{padding:12,borderTop:"1px solid #8885",display:"grid",gap:8}}><b>{r.request_number} · ৳{Number(r.amount).toLocaleString("en-BD")}</b><span>{r.source_customer_name} / {r.source_invoice_number} → {r.target_customer_name} / {r.target_invoice_number}</span><span>{r.reason}</span><div style={{display:"flex",gap:8}}><button disabled={busy} onClick={()=>decide(r.id,"approve")}>{t("Approve")}</button><button disabled={busy} onClick={()=>decide(r.id,"reject")}>{t("Reject")}</button></div></article>)}</section>
 <section style={{border:"1px solid #8885",borderRadius:12,padding:14}}><h2>{t("Request Approved Payment Reassignment")}</h2><p>Only completed payments can be requested. Another authorized approver must approve; approval rechecks the target invoice and writes ledger reversal + settlement entries.</p>
 <div style={{display:"grid",gap:8,maxWidth:560}}><label>{t("Original Payment ID")}<input value={paymentId} onChange={e=>setPaymentId(e.target.value)} inputMode="numeric"/></label><label>{t("Target Customer Invoice ID")}<input value={targetInvoiceId} onChange={e=>setTargetInvoiceId(e.target.value)} inputMode="numeric"/></label><label>{t("Reason")}<textarea value={reason} onChange={e=>setReason(e.target.value)} rows={3}/></label><button disabled={busy||!paymentId||!targetInvoiceId||reason.trim().length<5} onClick={request}>{t("Submit Reassignment Request")}</button></div></section>
 </main>;
}
