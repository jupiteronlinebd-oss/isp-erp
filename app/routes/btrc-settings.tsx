import { useEffect, useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!(session.role==="admin"||session.role==="super_admin"||hasPermission(session,"btrc.accounting.manage")))throw new Response("Forbidden",{status:403});
 return null;
}
type Setting={router_id:number;router_name:string;accounting_enabled:number;session_enabled:number;usage_enabled:number;flow_enabled:number;nat_enabled:number;dns_enabled:number;sampling_interval_seconds:number;retention_days:number};
const card:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:15};
const label:React.CSSProperties={fontSize:12,color:"#475569",fontWeight:650,display:"block",marginBottom:6};
const input:React.CSSProperties={padding:9,border:"1px solid #cbd5e1",borderRadius:7,width:"100%",background:"#fff"};
export default function BtrcSettings(){
 const [rows,setRows]=useState<Setting[]>([]),[loading,setLoading]=useState(true),[saving,setSaving]=useState<number|null>(null),[error,setError]=useState(""),[message,setMessage]=useState("");
 const load=()=>{setLoading(true);fetch("/api/btrc-accounting-settings",{cache:"no-store"}).then(async r=>{const j=await r.json();if(!r.ok||!j.success)throw new Error(j.error||"Settings load failed");setRows(j.routers||[])}).catch(e=>setError(e.message)).finally(()=>setLoading(false))};
 useEffect(()=>{load()},[]);
 const change=(id:number,key:keyof Setting,value:number)=>setRows(old=>old.map(x=>{if(x.router_id!==id)return x;if(key==="accounting_enabled"&&value===0)return {...x,accounting_enabled:0,session_enabled:0,usage_enabled:0,flow_enabled:0,nat_enabled:0,dns_enabled:0};return {...x,[key]:value}}));
 const save=async(row:Setting)=>{setSaving(row.router_id);setError("");setMessage("");try{const r=await fetch("/api/btrc-accounting-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(row)});const j=await r.json();if(!r.ok||!j.success)throw new Error(j.error||"Save failed");setMessage("Saved settings for "+row.router_name)}catch(e){setError(e instanceof Error?e.message:"Save failed")}finally{setSaving(null)}};
 const toggle=(row:Setting,key:"accounting_enabled"|"session_enabled"|"usage_enabled"|"flow_enabled"|"nat_enabled"|"dns_enabled",title:string)=><label style={{display:"flex",gap:8,alignItems:"center",fontSize:12,color:"#334155"}}><input type="checkbox" checked={!!row[key]} disabled={key!=="accounting_enabled"&&!row.accounting_enabled} onChange={e=>change(row.router_id,key,e.target.checked?1:0)}/>{title}</label>;
 return <main style={{maxWidth:1200,margin:"0 auto",padding:18,color:"#1e293b"}}>
 <header style={{marginBottom:16}}><h1 style={{fontSize:24,margin:"0 0 5px"}}>BTRC Accounting Settings</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>Router-wise collection controls. New routers remain disabled until an authorized user enables collection.</p></header>
 <div style={{...card,background:"#fffbeb",borderColor:"#fde68a",fontSize:12,color:"#92400e",marginBottom:14}}>Safety: Flow, NAT and DNS domain metadata can generate high-volume or sensitive records. Keep them OFF unless separately approved and tested. Retention is enforced automatically: operational, network and audit logs plus Monthly BTRC DIS snapshots are retained for 1825 days (5 years). Financial accounting records (invoices, payments and ledger) are retained for the lifetime of the ERP.</div>
 {error?<p style={{color:"#b91c1c",fontSize:13}}>{error}</p>:null}{message?<p style={{color:"#166534",fontSize:13}}>{message}</p>:null}
 {loading?<p>Loading routers…</p>:rows.length===0?<div style={card}>No registered network-ingest routers found. Register routers first; settings will appear here.</div>:<div style={{display:"grid",gap:12}}>{rows.map(row=><section key={row.router_id} style={card}>
 <div style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}><div><h2 style={{fontSize:16,margin:"0 0 4px"}}>{row.router_name}</h2><span style={{fontSize:11,color:"#64748b"}}>Router ID: {row.router_id}</span></div>{toggle(row,"accounting_enabled","Enable BTRC accounting for this router")}</div>
 <div style={{display:"flex",gap:18,flexWrap:"wrap",marginTop:14,padding:"12px 0",borderTop:"1px solid #e2e8f0",borderBottom:"1px solid #e2e8f0"}}>
 {toggle(row,"session_enabled","PPPoE Sessions")}{toggle(row,"usage_enabled","Usage Samples")}{toggle(row,"flow_enabled","Flow Logs")}{toggle(row,"nat_enabled","NAT Mapping")}{toggle(row,"dns_enabled","DNS Domain Metadata")}
 </div>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12,marginTop:13}}>
 <label><span style={label}>Sampling interval (seconds)</span><input style={input} type="number" min={30} max={3600} step={30} value={row.sampling_interval_seconds} onChange={e=>change(row.router_id,"sampling_interval_seconds",Number(e.target.value))}/></label>
 <label><span style={label}>Retention policy (days)</span><input style={input} type="number" min={1825} max={1825} step={1} value={1825} readOnly/></label>
 </div>
 <div style={{display:"flex",justifyContent:"flex-end",marginTop:12}}><button disabled={saving===row.router_id} onClick={()=>save(row)} style={{padding:"9px 16px",border:0,borderRadius:8,background:"#1d4ed8",color:"#fff",fontWeight:700}}>{saving===row.router_id?"Saving…":"Save Router Settings"}</button></div>
 </section>)}</div>}
 </main>;
}
