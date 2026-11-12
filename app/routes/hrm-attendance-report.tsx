import {useEffect,useState} from "react";
type ReportRow={staff_id:number;staff_name:string;department:string;recorded_days:number;present_days:number;absent_days:number;late_days:number;work_hours:number;overtime_hours:number};
type Summary={staff:number;present:number;absent:number;late:number;hours:number;overtime:number};
type Rule={id:number;rule_name:string;monthly_working_days:number;standard_work_hours:number;overtime_multiplier:number;absent_deduction_enabled:number;late_grace_minutes:number};
const panel:React.CSSProperties={background:"#fff",border:"1px solid #e1e7ef",borderRadius:13,padding:17};
const input:React.CSSProperties={width:"100%",padding:10,border:"1px solid #cbd5e1",borderRadius:8,color:"#173047"};
const label:React.CSSProperties={display:"grid",gap:6,fontSize:12,fontWeight:700,color:"#456075"};
const button:React.CSSProperties={border:0,borderRadius:8,padding:"10px 14px",background:"#12425f",color:"#fff",fontWeight:700,cursor:"pointer"};
const monthNow=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,7);
export default function HrmAttendanceReport(){
 const [month,setMonth]=useState(monthNow()),[rows,setRows]=useState<ReportRow[]>([]),[summary,setSummary]=useState<Summary|null>(null),[canExport,setCanExport]=useState(false),[rule,setRule]=useState<Rule|null>(null);
 const [canManage,setCanManage]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
 const [selected,setSelected]=useState<{id:number;name:string}|null>(null),[details,setDetails]=useState<{date:string;status:string;check_in:string|null;check_out:string|null;work_hours:number;overtime_hours:number;notes:string|null}[]>([]),[detailBusy,setDetailBusy]=useState(false),[detailError,setDetailError]=useState("");
 async function openDetails(id:number,name:string){
  setSelected({id,name});setDetails([]);setDetailError("");setDetailBusy(true);
  try{
   const response=await fetch("/api/hrm/attendance-report?"+new URLSearchParams({month,staff_id:String(id)}),{credentials:"same-origin",cache:"no-store"});
   const data=await response.json();
   if(!response.ok||!data.success)throw Error(data.error||"Attendance details unavailable");
   setDetails(data.records||[]);
  }catch(e){setDetailError(e instanceof Error?e.message:"Could not load attendance details");}
  finally{setDetailBusy(false);}
 }

 async function load(){
  try{const [a,b]=await Promise.all([fetch("/api/hrm/attendance-report?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"}),fetch("/api/hrm/payroll-rules",{credentials:"same-origin",cache:"no-store"})]);
   const ra=await a.json(),rb=await b.json();
   if(!a.ok||!ra.success)throw Error(ra.error||"HR attendance report unavailable");
   setRows(ra.records||[]);setSummary(ra.summary);setCanExport(!!ra.canExport);setError("");
   if(b.ok&&rb.success){setRule(rb.rule||null);setCanManage(!!rb.canManage);}
   else{setRule(null);setCanManage(false);}
  }catch(e){setError(e instanceof Error?e.message:"Report unavailable");setRows([]);setSummary(null);}
 }
 useEffect(()=>{setSelected(null);setDetails([]);void load();},[month]);
 async function saveRule(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!rule)return;setBusy(true);setError("");setMessage("");
  try{const r=await fetch("/api/hrm/payroll-rules",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({...rule,absent_deduction_enabled:Boolean(Number(rule.absent_deduction_enabled))})});
   const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||"Could not update payroll rules");
   setMessage(j.message||"Saved");await load();
  }catch(e){setError(e instanceof Error?e.message:"Unable to save settings");}finally{setBusy(false);}
 }
 const fmt=(v:unknown)=>Number(v||0).toLocaleString("en-BD",{maximumFractionDigits:2});
 return <main style={{maxWidth:1240,margin:"0 auto",display:"grid",gap:15,color:"#173047"}}>
  <header><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / HR &amp; Payroll</div><h1 style={{fontSize:25,margin:"6px 0"}}>Attendance Reports &amp; Payroll Rules</h1><p style={{fontSize:13,color:"#64748b"}}>Real recorded staff attendance only. Scope is enforced by HR permissions and staff Branch/POP assignments.</p></header>
  {message?<p role="status" style={{...panel,color:"#087443"}}>{message}</p>:null}
  {error?<p role="alert" style={{...panel,color:"#a33b35",borderColor:"#e5b5b5"}}>{error}</p>:null}
  <section style={panel}><div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:9,flexWrap:"wrap"}}><h2 style={{fontSize:17,margin:0}}>Monthly Attendance</h2><div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><input aria-label="Attendance month" type="month" style={{...input,width:155}} value={month} onChange={e=>setMonth(e.target.value)}/>{canExport?<a href={"/api/hrm/attendance-report?"+new URLSearchParams({month,format:"csv"})} style={{...button,display:"inline-block"}}>Export CSV</a>:null}</div></div>
  {summary?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:9,margin:"15px 0"}}>{[["Staff",summary.staff],["Present",summary.present],["Absent",summary.absent],["Late",summary.late],["Work Hours",summary.hours],["Overtime Hours",summary.overtime]].map(([name,value])=><div key={name} style={{background:"#f4f8fc",padding:12,borderRadius:8}}><div style={{fontSize:11,color:"#64748b"}}>{name}</div><strong style={{fontSize:20}}>{fmt(value)}</strong></div>)}</div>:null}
  <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:800,borderCollapse:"collapse",fontSize:12}}><thead><tr style={{background:"#eff4f8",textAlign:"left"}}>{["Staff","Department","Recorded","Present","Absent","Late","Hours","OT Hours"].map(x=><th key={x} style={{padding:10}}>{x}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.staff_id} style={{borderBottom:"1px solid #e8eef5"}}><td style={{padding:10,fontWeight:700}}>{r.staff_name}</td><td style={{padding:10}}>{r.department||"—"}</td><td style={{padding:10}}>{r.recorded_days}</td><td style={{padding:10}}><button type="button" disabled={!r.recorded_days} onClick={()=>void openDetails(r.staff_id,r.staff_name)} aria-label={"View attendance details for "+r.staff_name} style={{border:0,background:"transparent",color:"#075985",textDecoration:r.recorded_days?"underline":"none",fontWeight:700,cursor:r.recorded_days?"pointer":"default",padding:4}}>{r.present_days}</button></td><td style={{padding:10}}>{r.absent_days}</td><td style={{padding:10}}>{r.late_days}</td><td style={{padding:10}}>{fmt(r.work_hours)}</td><td style={{padding:10}}>{fmt(r.overtime_hours)}</td></tr>)}{!rows.length?<tr><td colSpan={8} style={{padding:16,color:"#64748b"}}>No recorded attendance in your authorized scope for this month.</td></tr>:null}</tbody></table></div><p style={{fontSize:11,color:"#64748b"}}>Missing dates are not silently counted as absence. GPS punches and biometric punches must be verified separately before combining payroll totals.</p></section>
  {selected?<section style={{...panel,borderColor:"#93c5fd"}} aria-label="Staff attendance details"><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}><h3 style={{margin:0,fontSize:16}}>{selected.name} — Attendance Details ({month})</h3><button type="button" onClick={()=>setSelected(null)} style={button}>Close</button></div>
   {detailBusy?<p role="status">Loading attendance records…</p>:detailError?<p role="alert">{detailError}</p>:details.length?<div style={{overflowX:"auto",marginTop:12}}><table style={{width:"100%",minWidth:650,borderCollapse:"collapse",fontSize:12}}><thead><tr>{["Date","Status","Check in","Check out","Hours","OT Hours","Notes"].map(x=><th key={x} style={{padding:8,textAlign:"left",background:"#eff4f8"}}>{x}</th>)}</tr></thead><tbody>{details.map(d=><tr key={d.date} style={{borderBottom:"1px solid #e8eef5"}}>{[d.date,d.status,d.check_in||"—",d.check_out||"—",fmt(d.work_hours),fmt(d.overtime_hours),d.notes||"—"].map((v,i)=><td key={i} style={{padding:8}}>{v}</td>)}</tr>)}</tbody></table></div>:<p>No attendance records for this month.</p>}
  </section>:null}
  {canManage&&rule?<section style={panel}><h2 style={{fontSize:17,margin:"0 0 8px"}}>Payroll Calculation Settings</h2><p style={{fontSize:12,color:"#64748b"}}>Settings affect future payroll drafts only; approved or previously generated payroll is not recalculated.</p>
   <form onSubmit={saveRule} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12}}>
    {([["monthly_working_days","Monthly working days",1,31,0.5],["standard_work_hours","Daily standard hours",0.5,24,0.5],["overtime_multiplier","Overtime multiplier",1,5,0.1],["late_grace_minutes","Late grace minutes",0,240,1]] as const).map(([key,name,min,max,step])=><label key={key} style={label}>{name}<input type="number" required min={min} max={max} step={step} style={input} value={rule[key]} onChange={e=>setRule(v=>v?{...v,[key]:Number(e.target.value)}:v)}/></label>)}
    <label style={label}>Absent deduction<select style={input} value={String(rule.absent_deduction_enabled)} onChange={e=>setRule(v=>v?{...v,absent_deduction_enabled:Number(e.target.value)}:v)}><option value="1">Enabled</option><option value="0">Disabled</option></select></label>
    <button disabled={busy} style={{...button,alignSelf:"end"}}>{busy?"Saving…":"Save Payroll Rules"}</button>
   </form></section>:null}
 </main>;
}
