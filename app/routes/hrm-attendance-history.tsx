import { useUiLanguage } from "../lib/use-ui-language";
import {useEffect,useState} from "react";
type EventItem={id:number;staff_id:number;staff_name:string;occurred_at:string;punch_type:string;source:string;processing_status:string;latitude:number|null;longitude:number|null;accuracy_m:number|null;device_name:string|null;device_uid:string|null;branch_name:string|null;location_name:string|null;attendance_site:string|null;external_employee_id:string|null;selfie_url:string|null};
type Payload={success:boolean;error?:string;scope:"self"|"team";canManage:boolean;canExport:boolean;records:EventItem[];summary:{totalEvents:number;mobileEvents:number;deviceEvents:number;processedEvents:number;pendingReview:number;uniqueStaffDays:number;uniqueStaff:number};note:string};
const thisMonth=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,7);
const surface:React.CSSProperties={border:"1px solid #dbe5ed",borderRadius:12,background:"#fff",padding:16};
const control:React.CSSProperties={border:"1px solid #cddbe6",borderRadius:8,padding:"9px 12px",background:"#fff",color:"#173047",fontSize:13};
export default function HrmAttendanceHistory({embedded=false,reportMonth}:{embedded?:boolean;reportMonth?:string}={}){
  const { t: tr } = useUiLanguage();
 const [month,setMonth]=useState(()=>reportMonth||thisMonth()),[scope,setScope]=useState(embedded?"team":"self"),[source,setSource]=useState("all");
 useEffect(()=>{if(reportMonth)setMonth(reportMonth);},[reportMonth]);
 const [data,setData]=useState<Payload|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false);
 const params=new URLSearchParams({month,scope,source});
 useEffect(()=>{let active=true;setLoading(true);
  fetch("/api/hrm/events?"+new URLSearchParams({month,scope,source}),{credentials:"same-origin",cache:"no-store"})
   .then(async r=>{const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||"Attendance history unavailable");return j as Payload;})
   .then(j=>{if(active){setData(j);setError("");}}).catch(e=>{if(active){setData(null);setError(String(e.message||e));}})
   .finally(()=>{if(active)setLoading(false);});return()=>{active=false;};
 },[month,scope,source]);
 const t=data?.summary;
 const mapLink=(e:EventItem)=>e.latitude===null||e.longitude===null?null:
  "https://www.google.com/maps?q="+encodeURIComponent(String(e.latitude)+","+String(e.longitude));
 return <div style={{maxWidth:1250,width:"100%",minWidth:0,display:"grid",gap:embedded?12:16,color:"#18364d",margin:"0 auto"}}>
  <style>{`@media(max-width:720px){.hrm-history-desktop{display:none!important}.hrm-history-mobile{display:grid!important;gap:10px}}`}</style>
  {!embedded?<header><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / HR &amp; Payroll</div><h1 style={{fontSize:25,margin:"7px 0"}}>{tr("Attendance Source History")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{tr("Mobile GPS and biometric device punches stay separate in the audit history. Daily payroll attendance is deduplicated per employee and date.")}</p></header>:null}

  <section style={surface}><div style={{display:"flex",alignItems:"end",gap:10,flexWrap:"wrap"}}>
   <label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{tr("Month (BDT)")}<input type="month" style={control} value={month} onChange={e=>setMonth(e.target.value)}/></label>
   <label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{tr("Source")}<select value={source} style={control} onChange={e=>setSource(e.target.value)}><option value="all">{tr("All sources")}</option><option value="Mobile GPS">{tr("Mobile GPS")}</option><option value="ZKTeco">{tr("ZKTeco")}</option><option value="Hikvision">{tr("Hikvision")}</option></select></label>
   {data?.canManage?<label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{tr("View")}<select style={control} value={scope} onChange={e=>setScope(e.target.value)}><option value="self">{tr("My attendance")}</option><option value="team">{tr("My authorized team")}</option></select></label>:null}
   {data?.canExport?<a href={"/api/hrm/events?"+params+"&format=csv"} style={{background:"#123b59",padding:"10px 14px",borderRadius:8,fontSize:13,color:"white",fontWeight:700}}>{tr("Export CSV")}</a>:null}
  </div></section>
  {error?<p role="alert" style={{...surface,color:"#b42318"}}>{error}</p>:null}
  {loading?<p style={{fontSize:13,color:"#64748b"}}>Loading verified attendance events…</p>:null}
  {t?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(135px,1fr))",gap:10}}>{[["Total Punches",t.totalEvents],["Mobile GPS",t.mobileEvents],["Device",t.deviceEvents],["Processed",t.processedEvents],["Review Pending",t.pendingReview],["Distinct Staff/Days",t.uniqueStaffDays]].map(([name,value])=><section key={String(name)} style={surface}><div style={{fontSize:12,color:"#64748b"}}>{name}</div><strong style={{fontSize:23}}>{value}</strong></section>)}</div>:null}
  <section style={{...surface,minWidth:0}}><h2 style={{fontSize:17,margin:"0 0 12px"}}>Detailed source ledger · Selfie &amp; GPS</h2>
   <div className="hrm-history-mobile" style={{display:"none"}}>
    {(data?.records||[]).map(e=><article key={e.id} style={{padding:12,border:"1px solid #dce6ed",borderRadius:10,display:"grid",gap:8}}>
     <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:7,flexWrap:"wrap"}}>
      <strong>{e.staff_name}</strong>
      <span style={{fontSize:12,color:"#496278"}}>{e.punch_type.replace("_"," ").toUpperCase()}</span>
     </div>
     <div style={{fontSize:12,color:"#64748b"}}>{e.occurred_at.replace("T"," ").replace("+06:00","")} · {e.source}</div>
     <div style={{fontSize:12}}>Site: {e.attendance_site||e.location_name||e.branch_name||"Not reported"}</div>
     <div style={{fontSize:12}}>GPS: {e.latitude!==null&&e.longitude!==null?Number(e.latitude).toFixed(5)+", "+Number(e.longitude).toFixed(5):"Not supplied"}</div>
     <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
      {e.selfie_url?<a href={e.selfie_url} target="_blank" rel="noopener noreferrer" style={{display:"inline-block",padding:"8px 12px",borderRadius:8,background:"#e2edfb",color:"#175e98",fontSize:13,fontWeight:800}}>{tr("View Selfie")}</a>:null}
      {mapLink(e)?<a href={mapLink(e)!} target="_blank" rel="noopener noreferrer" style={{display:"inline-block",padding:"8px 12px",borderRadius:8,background:"#e2f9ed",color:"#075c43",fontSize:13,fontWeight:800}}>{tr("View GPS Map")}</a>:null}
      {!e.selfie_url&&!mapLink(e)?<span style={{fontSize:12,color:"#64748b"}}>{tr("Selfie/GPS evidence not available for this source")}</span>:null}
     </div>
     <div style={{fontSize:11,color:e.processing_status==="processed"?"#087443":"#a16207"}}>{e.processing_status}</div>
    </article>)}
    {!data?.records?.length?<p>{tr("No records for selected month/source.")}</p>:null}
   </div>
   <div className="hrm-history-desktop" style={{overflowX:"auto",maxWidth:"100%"}}>
   <table style={{borderCollapse:"collapse",width:"100%",minWidth:1050,fontSize:12}}><thead><tr style={{background:"#edf4f9",textAlign:"left"}}>{["Employee","Bangladesh Time","Punch","Source / Method","Location / Branch","Coordinates / Accuracy","Selfie Evidence","Device ID","Review"].map(n=><th key={n} style={{padding:10}}>{n}</th>)}</tr></thead>
   <tbody>{(data?.records||[]).map(e=><tr key={e.id} style={{borderBottom:"1px solid #e6edf3"}}>
    <td style={{padding:10,fontWeight:700}}>{e.staff_name}<div style={{fontSize:11,color:"#64748b"}}>Staff #{e.staff_id}</div></td>
    <td style={{padding:10}}>{e.occurred_at.replace("T"," ").replace("+06:00","")} <small>{tr("BDT")}</small></td>
    <td style={{padding:10}}>{e.punch_type==="check_in"?"Check-in":e.punch_type==="check_out"?"Check-out":e.punch_type}</td>
    <td style={{padding:10}}><strong>{e.source}</strong><div style={{fontSize:11}}>{e.source==="Mobile GPS"?"Phone GPS":e.device_name||"Physical device"}</div></td>
    <td style={{padding:10}}>{[e.attendance_site||e.location_name,e.branch_name].filter(Boolean).join(" / ")||"Not reported"}</td>
    <td style={{padding:10}}>{e.latitude!==null&&e.longitude!==null?<>{Number(e.latitude).toFixed(5)}, {Number(e.longitude).toFixed(5)}<div style={{fontSize:11,color:"#64748b"}}>±{e.accuracy_m}m</div>{mapLink(e)?<a href={mapLink(e)!} target="_blank" rel="noopener noreferrer" style={{color:"#087443",fontWeight:700}}>{tr("Open GPS Map")}</a>:null}</>:<span>{tr("Device registered location only")}</span>}</td>
    <td style={{padding:10}}>{e.selfie_url?<a href={e.selfie_url} target="_blank" rel="noopener noreferrer" style={{color:"#195c97",fontWeight:700}}>{tr("View Selfie")}</a>:e.source==="Mobile GPS"?"No legacy photo":"Not applicable"}</td><td style={{padding:10}}>{e.device_uid||"—"}<div style={{fontSize:11,color:"#64748b"}}>{e.external_employee_id?"Employee ID: "+e.external_employee_id:""}</div></td>
    <td style={{padding:10,color:e.processing_status==="processed"?"#087443":"#ad6500",fontWeight:700}}>{e.processing_status}</td>
   </tr>)}{!data?.records.length?<tr><td colSpan={9} style={{padding:17,color:"#64748b"}}>{tr("No recorded punches for this selection. No demo attendance is shown.")}</td></tr>:null}</tbody></table>
   <p style={{fontSize:11,color:"#64748b",marginBottom:0}}>{data?.note}</p>
   </div>
  </section>
 </div>;
}
