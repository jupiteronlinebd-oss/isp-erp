import {useEffect,useState} from "react";
type WeeklyRow={staff_id:number;staff_name:string;weekday:number|null;effective_from:string|null;off_dates:string[];worked_dates:string[];partial_dates:string[];pending_dates:string[];approved_dates:string[];earned:number;used:number;balance:number};
type Data={success:boolean;month:string;standardHours:number;canManage:boolean;rows:WeeklyRow[];note:string;error?:string};
const dayNow=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,10);
const weekdays=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const input:React.CSSProperties={padding:9,border:"1px solid #cbd5e1",borderRadius:8,background:"white",color:"#173047",maxWidth:"100%"};
const button:React.CSSProperties={padding:"8px 11px",background:"#164763",color:"#fff",fontSize:12,fontWeight:700,border:0,borderRadius:8,cursor:"pointer"};
const section:React.CSSProperties={padding:17,background:"white",border:"1px solid #e1e7ee",borderRadius:12};
export default function HrmWeeklyOffs(){
 const [month,setMonth]=useState(dayNow().slice(0,7)),[effective,setEffective]=useState(dayNow());
 const [data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 async function load(){
  try{const r=await fetch("/api/hrm/weekly-offs?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"});
   const j=await r.json() as Data;if(!r.ok||!j.success)throw Error(j.error||"Could not load weekly-off roster");
   setData(j);setError("");
  }catch(e){setData(null);setError(e instanceof Error?e.message:"Could not load weekly-off roster");}
 }
 useEffect(()=>{void load();},[month]);
 async function change(payload:Record<string,unknown>){
  setBusy(true);setError("");setNotice("");
  try{const r=await fetch("/api/hrm/weekly-offs",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||"Unable to save");
   setNotice(j.message||"Saved");await load();
  }catch(e){setError(e instanceof Error?e.message:"Unable to save");}finally{setBusy(false);}
 }
 return <main style={{maxWidth:1240,margin:"0 auto",display:"grid",gap:14,color:"#173047"}}>
  <header><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / HR &amp; Payroll</div>
  <h1 style={{fontSize:24,margin:"5px 0"}}>Weekly Off &amp; Compensatory Leave</h1>
  <p style={{fontSize:13,color:"#64748b"}}>ISP weekly rota: four weekly offs per calendar month. Monthly payroll counts four scheduled off dates per month; when an employee has no configured roster, payroll retains the four-off monthly fallback. No past approved payroll is modified.</p>
  </header>
  {error?<div role="alert" style={{...section,color:"#a32626"}}>{error}</div>:null}
  {notice?<div role="status" style={{...section,color:"#087443"}}>{notice}</div>:null}
  <section style={section}><div style={{display:"flex",alignItems:"end",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>Reporting month<input type="month" value={month} onChange={e=>setMonth(e.target.value)} style={input}/></label>
   {data?.canManage?<label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>Rota effective from (this month may be backdated after HR review)<input type="date" min={month===dayNow().slice(0,7)?month+"-01":dayNow()} value={effective} onChange={e=>setEffective(e.target.value)} style={input}/></label>:null}
  </div>
  <p style={{fontSize:12,color:"#64748b"}}>Duty on a weekly off is counted as Present and flagged separately. A complete full-day shift may earn one compensatory leave day after HR approval. Partial shifts need review. No automatic extra cash is paid, and the same off day cannot earn duplicate credits.</p>
  <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:900,borderCollapse:"collapse",fontSize:12}}>
   <thead><tr style={{textAlign:"left",background:"#eff4f8"}}>{["Staff","Scheduled weekly off","Off dates in month","Off-day duty","Comp Off earned","Comp Off used","Available","HR decision"].map(t=><th key={t} style={{padding:10}}>{t}</th>)}</tr></thead>
   <tbody>{(data?.rows||[]).map(row=><tr key={row.staff_id} style={{borderBottom:"1px solid #e6edf4"}}>
    <td style={{padding:10,fontWeight:700}}>{row.staff_name}</td>
    <td style={{padding:10}}>{data?.canManage?<select aria-label={"Weekly off day for "+row.staff_name} style={input} value={row.weekday===null?"":String(row.weekday)} disabled={busy} onChange={e=>{if(e.target.value!=="")void change({operation:"set_roster",staff_id:row.staff_id,weekday:Number(e.target.value),effective_from:effective});}}>
     <option value="">Not configured</option>{weekdays.map((w,i)=><option key={w} value={String(i)}>{w}</option>)}
    </select>:row.weekday===null?"Not configured":weekdays[row.weekday]}
    {data?.canManage&&row.weekday!==null?<button type="button" disabled={busy} style={{...button,margin:"5px 0 0",padding:"5px 8px"}} onClick={()=>void change({operation:"set_roster",staff_id:row.staff_id,weekday:row.weekday,effective_from:effective})}>Apply selected effective date</button>:null}
    <div style={{fontSize:10,color:"#64748b"}}>{row.effective_from?"Effective "+row.effective_from:"Assign a weekday"}</div></td>
    <td style={{padding:10}}>{row.off_dates.join(", ")||"—"}</td>
    <td style={{padding:10}}><strong>{row.worked_dates.length}</strong>
      {row.partial_dates.length?<div style={{color:"#9a5c07"}}>{row.partial_dates.length} partial, review</div>:null}
    </td>
    <td style={{padding:10}}>{row.earned}</td><td style={{padding:10}}>{row.used}</td><td style={{padding:10,fontWeight:800,color:"#087443"}}>{row.balance}</td>
    <td style={{padding:10}}>{data?.canManage&&row.pending_dates.length?<div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
     {row.pending_dates.map(date=><button key={date} style={{...button,background:"#087443"}} disabled={busy} onClick={()=>void change({operation:"approve_comp_off",staff_id:row.staff_id,work_date:date})}>Approve {date}</button>)}
    </div>:row.weekday===null?"Set roster first":"—"}</td>
   </tr>)}{!data?.rows.length?<tr><td colSpan={8} style={{padding:17,color:"#64748b"}}>No staff data in your authorized scope.</td></tr>:null}</tbody>
  </table></div>
  <p style={{fontSize:11,color:"#64748b",marginBottom:0}}>{data?.note||"Only authorized HR and admins can manage rota and credits."}</p>
  </section>
  <section style={section}><strong>Using earned Comp Off</strong><p style={{fontSize:13}}>Staff may request a one-day <a href="/modules/leave">Comp Off in Leave Management</a>. HR approves only when earned credit remains available. Salary adjustments and cash payments are not automatic.</p></section>
 </main>;
}
