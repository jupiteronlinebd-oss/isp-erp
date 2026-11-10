import {useEffect,useState} from "react";
import {useParams,Link} from "react-router";
export default function ClientDiscounts(){
 const {customerId}=useParams();const [rows,setRows]=useState<any[]>([]),[permissions,setPermissions]=useState<any>({}),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const [kind,setKind]=useState("fixed"),[scope,setScope]=useState("one_time"),[value,setValue]=useState(""),[reason,setReason]=useState("");
 const refresh=async()=>{try{const r=await fetch("/api/client-discounts?customer_id="+encodeURIComponent(customerId||""),{credentials:"same-origin"});const d:any=await r.json();if(!r.ok)throw Error(d.error||"Unable to load");setRows(d.requests||[]);setPermissions(d);setError("")}catch(e:any){setError(e.message)}};
 useEffect(()=>{void refresh()},[customerId]);
 const submit=async(body:any)=>{setBusy(true);try{const r=await fetch("/api/client-discounts",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const d:any=await r.json();if(!r.ok)throw Error(d.error||"Request failed");setReason("");setValue("");await refresh()}catch(e:any){setError(e.message)}finally{setBusy(false)}};
 return <main style={{maxWidth:960,margin:"25px auto",padding:18,background:"#fff",borderRadius:12,color:"#20394d"}}>
 <Link to={"/customers/"+customerId}>← Client Profile</Link><h1>Client Discount & Approval</h1>
 <p>Client #{customerId} · Pending requests never change an invoice. Approval is recorded for billing integration.</p>
 {error&&<p role="alert" style={{color:"#b91c1c"}}>{error}</p>}
 {permissions.can_request&&<form onSubmit={e=>{e.preventDefault();void submit({action:"request",customer_id:Number(customerId),discount_kind:kind,discount_scope:scope,discount_value:Number(value),reason})}} style={{display:"grid",gap:12,maxWidth:550}}>
 <label>Discount type <select value={kind} onChange={e=>setKind(e.target.value)}><option value="fixed">Fixed amount (৳)</option><option value="percent">Percentage (%)</option></select></label>
 <label>Duration <select value={scope} onChange={e=>setScope(e.target.value)}><option value="one_time">One-time</option><option value="recurring">Recurring monthly</option></select></label>
 <label>Value <input type="number" min="0.01" max={kind==="percent"?100:undefined} step="0.01" required value={value} onChange={e=>setValue(e.target.value)}/></label>
 <label>Reason <textarea required maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
 <button disabled={busy} type="submit">Submit for approval</button></form>}
 <h2>Discount Requests</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr>{["ID","Type","Value","Scope","Reason","Status","Actions"].map(x=><th key={x} style={{textAlign:"left",padding:10,borderBottom:"1px solid #ccc"}}>{x}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.id}>{[r.id,r.discount_kind,r.discount_value,r.discount_scope,r.reason,r.status].map((x,i)=><td key={i} style={{padding:10,borderBottom:"1px solid #eee"}}>{x}</td>)}<td>{r.status==="pending"&&permissions.can_approve?<><button disabled={busy} onClick={()=>void submit({action:"approve",id:r.id})}>Approve</button> <button disabled={busy} onClick={()=>void submit({action:"reject",id:r.id})}>Reject</button></>:"—"}</td></tr>)}</tbody></table></div>
 </main>;
}
