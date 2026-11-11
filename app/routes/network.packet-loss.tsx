import {formatPingTimestamp} from "../lib/ping-timestamp";
import {useEffect,useState} from "react";
type RecordRow={id:number;router_id:number;router_name:string;target_key:string;target_label:string;source_ip?:string|null;destination_ip?:string|null;target_address?:string|null;wan_interface?:string|null;gateway_ip?:string|null;packet_loss:number;source_timestamp:string;received_at:string;event_id:string};
type Summary={target_key:string;target_label:string;incidents:number;average_loss:number;maximum_loss:number;last_occurrence:string};
const targets=["google","facebook","youtube","whatsapp","imo","cloudflare","gateway"];
const names:Record<string,string>={google:"Google",facebook:"Facebook",youtube:"YouTube",whatsapp:"WhatsApp",imo:"IMO",cloudflare:"Cloudflare",gateway:"Gateway"};
type SavedSite={id:number;name:string;address:string;target_key:string;sync_status:string};
export default function PacketLossReport(){
 const [showAdd,setShowAdd]=useState(false),[editingSiteId,setEditingSiteId]=useState<number|null>(null),[siteName,setSiteName]=useState(""),[siteAddress,setSiteAddress]=useState(""),[savedSites,setSavedSites]=useState<SavedSite[]>([]),[siteMessage,setSiteMessage]=useState(""),[saving,setSaving]=useState(false);
 const loadSites=async()=>{try{const response=await fetch("/api/network-ingest/ping-targets",{cache:"no-store"});const data=await response.json();if(response.ok&&data.success)setSavedSites(data.targets||[]);}catch{}};
 useEffect(()=>{loadSites();const timer=setInterval(loadSites,30000);return()=>clearInterval(timer)},[]);

 const beginSiteEdit=(site:SavedSite)=>{setEditingSiteId(site.id);setSiteName(site.name);setSiteAddress(site.address);setSiteMessage("");setShowAdd(true);};
 const beginSiteAdd=()=>{setEditingSiteId(null);setSiteName("");setSiteAddress("");setSiteMessage("");setShowAdd(true);};
 const addSite=async()=>{
  if(saving)return;
  setSaving(true);setSiteMessage("");
  try{
   const isEdit=editingSiteId!==null;
   const response=await fetch("/api/network-ingest/ping-targets",{
    method:isEdit?"PATCH":"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({id:editingSiteId,name:siteName.trim(),address:siteAddress.trim()})
   });
   const data=await response.json();
   if(!response.ok||!data.success)throw new Error(data.error||"Unable to save site");
   const saved:SavedSite=data.target;
   setSavedSites(prev=>[saved,...prev.filter(site=>site.id!==saved.id)]);
   if(isEdit)setTarget(saved.target_key);
   setSiteName("");setSiteAddress("");setEditingSiteId(null);
   setSiteMessage(isEdit?"Site updated. Router sync is pending until acknowledged. Existing ping history is preserved.":"Site saved. Router sync is pending until acknowledged.");
   await loadSites();
  }catch(e:any){setSiteMessage(e.message||"Save failed");}
  finally{setSaving(false);}
 };
 const [rows,setRows]=useState<RecordRow[]>([]),[summary,setSummary]=useState<Summary[]>([]),[total,setTotal]=useState(0),[offset,setOffset]=useState(0),[target,setTarget]=useState(""),[from,setFrom]=useState(""),[to,setTo]=useState(""),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 useEffect(()=>{let active=true;async function load(){try{const params=new URLSearchParams({limit:"100",offset:String(offset)});if(target)params.set("target",target);if(from)params.set("from",from);if(to)params.set("to",to);const response=await fetch("/api/network-ingest/packet-loss?"+params,{headers:{Accept:"application/json"},cache:"no-store"});const data=await response.json();if(!response.ok||!data.success)throw new Error(data.error||"Unable to load packet loss history");if(active){setRows(data.rows||[]);setSummary(data.summary||[]);setTotal(data.total||0);setError("");}}catch(e:any){if(active)setError(e.message||"Unable to load history");}finally{if(active)setLoading(false);}}load();const timer=setInterval(load,30000);return()=>{active=false;clearInterval(timer)};},[offset,target,from,to]);
 const destinationIp=(p:RecordRow)=>{const stored=p.destination_ip?.trim();if(stored)return stored;const address=p.target_address?.trim();if(!address)return "Not Recorded";const ipv4=address.split(".");if(ipv4.length===4&&ipv4.every(part=>/^\d{1,3}$/.test(part)&&Number(part)<=255))return address;return "Not Recorded";};
 const exportPdf=async()=>{if(!rows.length)return;const generatedAt=new Date().toISOString();const reportRows=rows.map(p=>[p.target_label,p.router_name,p.source_ip||"Not Recorded",destinationIp(p),p.wan_interface||"Not Recorded",p.gateway_ip||"Not Recorded",Number(p.packet_loss).toFixed(1)+"%",formatPingTimestamp(p.source_timestamp),formatPingTimestamp(p.received_at),p.event_id||""]);const payload=JSON.stringify({generatedAt,filters:{target,from,to,offset},rows:reportRows});const bytes=new TextEncoder().encode(payload);const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("");const reportId="PLH-"+hash.slice(0,16).toUpperCase();const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]||c));const win=window.open("","_blank");if(!win){setError("Allow pop-ups to export PDF");return;}win.document.write('<!doctype html><html><head><title>'+reportId+'</title><style>body{font:12px Arial,sans-serif;margin:24px;color:#142033}h1{font-size:22px}table{width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #cbd5e1;padding:6px;text-align:left;overflow-wrap:anywhere}th{background:#e2e8f0}.meta{margin:12px 0;line-height:1.7}@page{size:A4 landscape;margin:12mm}</style></head><body><h1>JupiterBD ERP — Packet Loss History</h1><div class="meta">Report ID: '+reportId+'<br>Generated (UTC): '+generatedAt+'<br>Target: '+esc(target||"All")+' | From: '+esc(from||"Any")+' | To: '+esc(to||"Any")+'<br>Records on this page: '+rows.length+' | Page offset: '+offset+' | Matching records: '+total+'<br>SHA-256 of export payload: '+hash+'<br><strong>Unsigned report — digital signature and independent server verification not yet available.</strong></div><table><thead><tr>'+["Site","Router","Source IP","Destination IP","WAN Interface","Gateway","Loss","Ping time","Received","Event ID"].map(x=>"<th>"+x+"</th>").join("")+'</tr></thead><tbody>'+reportRows.map(row=>"<tr>"+row.map(x=>"<td>"+esc(String(x))+"</td>").join("")+"</tr>").join("")+'</tbody></table></body></html>');win.document.close();win.focus();win.print();};
 const badge=(loss:number)=>({background:loss>=50?"#fee2e2":loss>=10?"#ffedd5":"#fef9c3",color:loss>=50?"#991b1b":loss>=10?"#9a3412":"#854d0e"});
 return <main style={{padding:20,maxWidth:1300,margin:"auto"}}><h1 style={{marginBottom:4}}>Packet Loss History</h1><p style={{color:"#64748b"}}>Network / Packet Loss History · Only recorded samples with at least 1% packet loss · Times shown in Bangladesh time (BDT, UTC+06:00) · Auto-refresh every 30 seconds</p>

 <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"end",margin:"18px 0"}}>
  <label>Website / Target <select value={target} onChange={e=>{setTarget(e.target.value);setOffset(0)}}>
   <option value="">All sites</option>{targets.map(t=><option key={t} value={t}>{names[t]}</option>)}
   {savedSites.map(site=><option key={site.target_key} value={site.target_key}>{site.name} — {site.sync_status==="pending"?"Pending Sync":site.sync_status}</option>)}
  </select></label>
  <button type="button" onClick={beginSiteAdd}>+ Add Site</button>
  {savedSites.some(site=>site.target_key===target)?<button type="button" onClick={()=>{const site=savedSites.find(s=>s.target_key===target);if(site)beginSiteEdit(site);}}>Edit Selected Site</button>:null}
  <label>From <input type="date" value={from} onChange={e=>{setFrom(e.target.value);setOffset(0)}}/></label>
  <label>To <input type="date" value={to} onChange={e=>{setTo(e.target.value);setOffset(0)}}/></label>
  {(from||to)?<button type="button" onClick={()=>{setFrom("");setTo("");setOffset(0)}}>Clear Dates</button>:null}
  <button onClick={exportPdf} disabled={!rows.length}>Export current page PDF</button>
 </div>
 {showAdd?<section style={{padding:14,border:"1px solid #cbd5e1",borderRadius:10,marginBottom:16,background:"#f8fafc"}}>
  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
   <strong>{editingSiteId!==null?"Edit Ping Site":"Add Ping Site"}</strong>
   <button type="button" onClick={()=>{setShowAdd(false);setSiteMessage("");setEditingSiteId(null);}} disabled={saving}>Close</button>
  </div>
  <p style={{fontSize:12}}>{editingSiteId!==null?"Edit the saved name or destination. Previous ping records and Event IDs remain unchanged; edits need a fresh router acknowledgment.":"Enter a domain or IPv4 address. Saving is immediate; router sync remains pending until confirmed."}</p>
  <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
   <input aria-label="Website name" placeholder="Website name" value={siteName} onChange={e=>setSiteName(e.target.value)}/>
   <input aria-label="Domain or IP address" placeholder="Domain or IP address" value={siteAddress} onChange={e=>setSiteAddress(e.target.value)}/>
   <button type="button" onClick={addSite} disabled={saving||!siteAddress.trim()}>{saving?"Saving…":editingSiteId!==null?"Save Changes":"Save Site"}</button>
   {editingSiteId!==null?<button type="button" onClick={beginSiteAdd} disabled={saving}>Cancel Edit</button>:null}
  </div>
  {siteMessage?<p role="status" style={{fontSize:12,color:"#14532d"}}>{siteMessage}</p>:null}
  {savedSites.length?<div style={{marginTop:14,borderTop:"1px solid #dce4ef",paddingTop:10}}>
   <strong style={{fontSize:13}}>Saved Ping Sites</strong>
   <div style={{display:"grid",gap:7,marginTop:8}}>
    {savedSites.map(site=><div key={site.id} style={{display:"flex",gap:8,flexWrap:"wrap",justifyContent:"space-between",alignItems:"center",padding:8,border:"1px solid #dce4ef",borderRadius:8,background:"#fff"}}>
     <span style={{fontSize:12}}><b>{site.name}</b> · {site.address} <span style={{color:"#64748b"}}>({site.sync_status})</span></span>
     <button type="button" onClick={()=>beginSiteEdit(site)} disabled={saving}>Edit</button>
    </div>)}
   </div>
  </div>:null}
 </section>:null}
 {error?<p role="alert" style={{color:"#b91c1c"}}>{error}</p>:<><h2 style={{fontSize:18}}>Site-wise Packet Loss Summary</h2><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12,marginBottom:22}}>{summary.map(s=><section key={s.target_key} style={{border:"1px solid #dce4ef",borderRadius:12,padding:16,background:"#fff"}}><strong style={{fontSize:17}}>{s.target_label}</strong><div style={{fontSize:25,fontWeight:800,margin:"9px 0",color:"#b91c1c"}}>{Number(s.maximum_loss).toFixed(1)}% <span style={{fontSize:12,color:"#64748b"}}>maximum</span></div><div>Average: <b>{Number(s.average_loss).toFixed(1)}%</b></div><div>Loss events: <b>{s.incidents}</b></div><div style={{fontSize:11,color:"#64748b",marginTop:6}}>Last: {formatPingTimestamp(s.last_occurrence)}</div></section>)}</div>
 <h2 style={{fontSize:18}}>Individual Loss Records ({total})</h2>{loading?<p>Loading records…</p>:null}<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:800}}><thead><tr style={{background:"#f1f5f9"}}>{["Site","Router","Source IP","Destination IP","WAN Interface","Gateway","Packet Loss","Time of Ping","Received by ERP","Event ID"].map(h=><th key={h} style={{textAlign:"left",padding:12}}>{h}</th>)}</tr></thead><tbody>{rows.map(p=><tr key={p.target_key+":"+p.router_id+":"+p.event_id} style={{borderBottom:"1px solid #e2e8f0"}}><td style={{padding:12,fontWeight:700}}>{p.target_label}</td><td>{p.router_name}</td><td>{p.source_ip||"Not Recorded"}</td><td>{destinationIp(p)}</td><td>{p.wan_interface||"Not Recorded"}</td><td>{p.gateway_ip||"Not Recorded"}</td><td><span style={{...badge(Number(p.packet_loss)),padding:"5px 10px",borderRadius:8,fontWeight:800}}>{Number(p.packet_loss).toFixed(1)}%</span></td><td>{formatPingTimestamp(p.source_timestamp)}</td><td>{formatPingTimestamp(p.received_at)}</td><td style={{fontFamily:"monospace",fontSize:11,wordBreak:"break-all"}}>{p.event_id}</td></tr>)}</tbody></table></div>{!rows.length&&!loading?<p>No recorded packet loss of 1% or higher matches the filters.</p>:null}<div style={{display:"flex",gap:12,alignItems:"center",marginTop:16}}><button disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-100))}>Previous</button><span>{total?offset+1:0}–{Math.min(offset+100,total)} of {total}</span><button disabled={offset+100>=total} onClick={()=>setOffset(offset+100)}>Next</button></div><p style={{fontSize:12,color:"#64748b"}}>Summary covers only matching records with packet loss of at least 1%, not every ping sample. PDF export prints the current page only; use Save as PDF. Report is unsigned and not independently verifiable yet. Ping time is the router event time; Received by ERP is the server receipt time. Both are displayed in Bangladesh local time with seconds.</p></>}</main>;
}
