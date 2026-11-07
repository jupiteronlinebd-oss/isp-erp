import { useEffect, useState } from "react";

type Payment = {id:number;invoice_id:number;customer_id:number;amount:number;payment_method:string;transaction_id:string|null;reference:string|null;payment_date:string;received_by:number|null;customer_name:string|null;invoice_number:string|null;payer_name:string|null;payer_phone:string|null;entered_customer_code:string|null};
type Reassignment = {id:number;request_number:string;from_customer_name:string;to_customer_name:string;invoice_number:string;amount:number;reason:string;created_at:string};
type Transfer = {id:number;request_number:string;from_account:string;to_account:string;amount:number;currency:string;reference:string|null;reason:string;requested_by:number;created_at:string};
type ApiResult<T> = {success:boolean;data?:T;error?:string;message?:string};

export default function PaymentApprovalsPage(){
 const [payments,setPayments]=useState<Payment[]>([]);
 const [transfers,setTransfers]=useState<Transfer[]>([]);
 const [reassignments,setReassignments]=useState<Reassignment[]>([]);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState("");
 const [notice,setNotice]=useState("");
 const [error,setError]=useState("");
 const [paymentAccess,setPaymentAccess]=useState(true);
 const [transferAccess,setTransferAccess]=useState(true);
 const [reassignmentAccess,setReassignmentAccess]=useState(true);
 async function load(){
  setLoading(true);setError("");
  try{
   const [p,t,r]=await Promise.all([
    fetch("/api/payments/approvals",{credentials:"same-origin",cache:"no-store"}),
    fetch("/api/payment-transfers/approvals",{credentials:"same-origin",cache:"no-store"}),
    fetch("/api/payment-reassignment-approvals",{credentials:"same-origin",cache:"no-store"})
   ]);
   const [pj,tj,rj]=await Promise.all([p.json() as Promise<ApiResult<Payment[]>>,t.json() as Promise<ApiResult<Transfer[]>>,r.json() as Promise<ApiResult<Reassignment[]>>]);
   if(!p.ok && p.status!==403) throw new Error(pj.error||"Payment approval list could not be loaded");
   if(!t.ok && t.status!==403) throw new Error(tj.error||"Transfer approval list could not be loaded");
   if(!r.ok && r.status!==403) throw new Error(rj.error||"Payment reassignment approval list could not be loaded");
   setPaymentAccess(p.ok&&pj.success);setTransferAccess(t.ok&&tj.success);setReassignmentAccess(r.ok&&rj.success);
   setPayments(p.ok&&pj.success?pj.data||[]:[]);setTransfers(t.ok&&tj.success?tj.data||[]:[]);setReassignments(r.ok&&rj.success?rj.data||[]:[]);
  }catch(e){setError(e instanceof Error?e.message:"Could not load approvals");}
  finally{setLoading(false);}
 }
 useEffect(()=>{void load();},[]);
 async function decide(kind:"payment"|"transfer"|"reassignment",id:number,decision:"approve"|"reject"){
  const key=kind+":"+id;setBusy(key);setError("");setNotice("");
  try{
   const url=kind==="payment"?"/api/payments/approvals":kind==="transfer"?"/api/payment-transfers/approvals":"/api/payment-reassignment-approvals";
   const payload=kind==="payment"?{payment_id:id,decision}:{request_id:id,decision};
   const r=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const j=await r.json();
   if(!r.ok||!j.success) throw new Error(j.error||"Decision could not be saved");
   setNotice(j.message||"Decision saved");await load();
  }catch(e){setError(e instanceof Error?e.message:"Decision failed");}
  finally{setBusy("");}
 }
 const money=(v:number)=>"৳"+Number(v||0).toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
 const panel:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,marginBottom:16};
 const btn=(bg:string):React.CSSProperties=>({border:0,borderRadius:7,padding:"8px 12px",background:bg,color:"#fff",fontWeight:700,cursor:"pointer",fontSize:12});
 return <main style={{maxWidth:1200,margin:"0 auto",color:"#1e293b"}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",marginBottom:18}}>
   <div><div style={{fontSize:12,color:"#64748b"}}>Finance / Controls</div><h1 style={{fontSize:25,margin:"5px 0"}}>Payment & Transfer Approvals</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>Review pending entries. The person who submitted a payment or transfer cannot approve it.</p></div>
   <button onClick={()=>void load()} disabled={loading||!!busy} style={btn("#334155")}>↻ Refresh</button>
  </header>
  {notice&&<p role="status" style={{background:"#ecfdf5",color:"#047857",padding:11,borderRadius:8}}>{notice}</p>}
  {error&&<p role="alert" style={{background:"#fef2f2",color:"#b91c1c",padding:11,borderRadius:8}}>{error}</p>}
  {paymentAccess&&<section style={panel}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><h2 style={{fontSize:17,margin:0}}>Pending customer payments</h2><strong>{payments.length}</strong></div>
   {loading?<p style={{color:"#64748b"}}>Loading…</p>:payments.length===0?<p style={{color:"#64748b"}}>No pending customer payments.</p>:
    <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:980}}><thead><tr>{["Date","Invoice","Customer","Entered Code","Actual Payer","Method / Reference","Amount","Decision"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"}}>{x}</th>)}</tr></thead><tbody>{payments.map(p=><tr key={p.id}>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{String(p.payment_date||"").slice(0,16)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.invoice_number||("Invoice #"+p.invoice_id)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.customer_name||("Customer #"+p.customer_id)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.entered_customer_code||"—"}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.payer_name||"—"}<div style={{color:"#64748b"}}>{p.payer_phone||"—"}</div></td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.payment_method}<div style={{color:"#64748b"}}>{p.reference||p.transaction_id||"—"}</div></td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9",fontWeight:700}}>{money(p.amount)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9",whiteSpace:"nowrap"}}><button disabled={!!busy} onClick={()=>void decide("payment",p.id,"approve")} style={btn("#15803d")}>{busy==="payment:"+p.id?"…":"Approve"}</button> <button disabled={!!busy} onClick={()=>void decide("payment",p.id,"reject")} style={btn("#b91c1c")}>Reject</button></td>
    </tr>)}</tbody></table></div>}
  </section>}
  {transferAccess&&<section style={panel}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><h2 style={{fontSize:17,margin:0}}>Pending account transfers</h2><strong>{transfers.length}</strong></div>
   {loading?<p style={{color:"#64748b"}}>Loading…</p>:transfers.length===0?<p style={{color:"#64748b"}}>No pending transfer requests.</p>:
    <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:760}}><thead><tr>{["Request","From → To","Reason / Reference","Requested","Amount","Decision"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"}}>{x}</th>)}</tr></thead><tbody>{transfers.map(t=><tr key={t.id}>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{t.request_number}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{t.from_account} → {t.to_account}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{t.reason}<div style={{color:"#64748b"}}>{t.reference||"—"}</div></td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{String(t.created_at||"").slice(0,16)}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9",fontWeight:700}}>{money(t.amount)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9",whiteSpace:"nowrap"}}><button disabled={!!busy} onClick={()=>void decide("transfer",t.id,"approve")} style={btn("#15803d")}>{busy==="transfer:"+t.id?"…":"Approve"}</button> <button disabled={!!busy} onClick={()=>void decide("transfer",t.id,"reject")} style={btn("#b91c1c")}>Reject</button></td>
    </tr>)}</tbody></table></div>}
  </section>}
  {reassignmentAccess&&<section style={panel}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><h2 style={{fontSize:17,margin:0}}>Pending customer payment reassignments</h2><strong>{reassignments.length}</strong></div>
   {loading?<p style={{color:"#64748b"}}>Loading…</p>:reassignments.length===0?<p style={{color:"#64748b"}}>No pending customer payment reassignments.</p>:
    <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:850}}><thead><tr>{["Request","From customer → To customer","Target invoice","Reason","Amount","Decision"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"}}>{x}</th>)}</tr></thead><tbody>{reassignments.map(r=><tr key={r.id}>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{r.request_number}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{r.from_customer_name} → {r.to_customer_name}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{r.invoice_number}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{r.reason}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9",fontWeight:700}}>{money(r.amount)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9",whiteSpace:"nowrap"}}><button disabled={!!busy} onClick={()=>void decide("reassignment",r.id,"approve")} style={btn("#15803d")}>Approve</button> <button disabled={!!busy} onClick={()=>void decide("reassignment",r.id,"reject")} style={btn("#b91c1c")}>Reject</button></td>
    </tr>)}</tbody></table></div>}
  </section>}
  {!paymentAccess&&!transferAccess&&!reassignmentAccess&&<p style={{color:"#64748b"}}>Your account does not have approval permissions.</p>}
 </main>;
}
