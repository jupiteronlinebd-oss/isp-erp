import {useEffect,useState} from "react";
import StaffDocumentsPanel from "./StaffDocumentsPanel";
type SelfDay={date:string;status:string;check_in:string|null;check_out:string|null;work_hours:number;overtime_hours:number;break_minutes:number};
type Overview={success:boolean;error?:string;month:string;staff_id:number;staff_name:string;can_view_documents:boolean;
 summary:{present_days:number;absent_days:number;needs_roster_days:number;weekly_off_days:number|null;leave_days:number;work_hours:number;break_minutes:number;scheduled_working_days:number|null};
 can_view_weekly_off:boolean;can_view_salary:boolean;scheduled_weekly_off_dates:string[];days:SelfDay[];
 salary:{id:number;month:string;net_salary:number;status:string;paid_date:string|null}|null};
const card:React.CSSProperties={border:"1px solid #dce6ef",padding:13,borderRadius:11,background:"#fff",minWidth:0};
const stamp=(v:string|null)=>v?String(v).replace("T"," ").replace("+06:00","").slice(11,16):"—";
export default function StaffSelfSummary({month}:{month:string}){
 const [data,setData]=useState<Overview|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 useEffect(()=>{
  let active=true;setLoading(true);
  fetch("/api/hrm/my-overview?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"})
   .then(async r=>{const j=await r.json() as Overview;if(!r.ok||!j.success)throw Error(j.error||"My attendance unavailable");return j;})
   .then(j=>{if(active){setData(j);setError("");}})
   .catch(e=>{if(active){setError(String(e.message||e));setData(null);}})
   .finally(()=>{if(active)setLoading(false);});
  return()=>{active=false};
 },[month]);
 return <section style={{...card,display:"grid",gap:11}}>
  <h2 style={{fontSize:17,margin:0}}>My Monthly Attendance · {month}</h2>
  {loading?<p style={{fontSize:12,color:"#64748b"}}>Loading my report…</p>:null}
  {error?<p role="alert" style={{fontSize:12,color:"#a32626"}}>{error}</p>:null}
  {data?<><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:8}}>
   {([["Present",data.summary.present_days],["Absent",data.summary.absent_days],["Needs Roster",data.summary.needs_roster_days],["Leave",data.summary.leave_days],["Work Hours",data.summary.work_hours],["Lunch (min)",data.summary.break_minutes]] as const).map(([label,value])=><div key={label} style={{padding:9,borderRadius:9,background:"#f0f5f9"}}>
    <div style={{fontSize:12,color:"#526a7d"}}>{label}</div><strong style={{fontSize:19}}>{value}</strong>
   </div>)}
  </div>
  {data.can_view_weekly_off?<div style={{background:"#edf8f7",padding:12,borderRadius:9}}>
   <strong>My Weekly Off</strong>
   <p style={{fontSize:13,margin:"5px 0"}}>Scheduled off days: {data.summary.weekly_off_days} · Working days: {data.summary.scheduled_working_days}</p>
   <p style={{fontSize:12,margin:0,color:"#4b6477"}}>{data.scheduled_weekly_off_dates.join(", ")||"HR has not configured your weekly-off dates."}</p>
  </div>:null}
  {data.can_view_salary?<div style={{background:"#f0f1fa",padding:12,borderRadius:9}}>
   <strong>My Salary · Published Payslip</strong>
   {data.salary?<p style={{fontSize:13,margin:"5px 0"}}>৳{Number(data.salary.net_salary||0).toLocaleString("en-BD",{minimumFractionDigits:2})} · {data.salary.status} · <a href={"/modules/hrm-payslip/"+data.salary.id} style={{fontWeight:700}}>View Payslip</a></p>
    :<p style={{fontSize:12,margin:"5px 0"}}>No approved or paid payslip published for this month.</p>}
  </div>:null}
  <div style={{overflowX:"auto",maxWidth:"100%"}}>
   <table style={{borderCollapse:"collapse",minWidth:520,width:"100%",fontSize:12}}>
    <thead><tr style={{background:"#eaf1f8"}}>{["Date","Status","Check In","Check Out","Work hours","Lunch min"].map(x=><th key={x} style={{padding:9,textAlign:"left"}}>{x}</th>)}</tr></thead>
    <tbody>{data.days.map(d=><tr key={d.date} style={{borderBottom:"1px solid #e7edf3"}}>
     <td style={{padding:9}}>{d.date}</td><td style={{padding:9}}>{d.status}</td><td style={{padding:9}}>{stamp(d.check_in)}</td>
     <td style={{padding:9}}>{stamp(d.check_out)}</td><td style={{padding:9}}>{d.work_hours.toFixed(2)}</td><td style={{padding:9}}>{d.break_minutes}</td>
    </tr>)}{!data.days.length?<tr><td colSpan={6} style={{padding:12,color:"#64748b"}}>No completed attendance records for this month.</td></tr>:null}</tbody>
   </table>
  </div>{data.can_view_documents?<StaffDocumentsPanel staffId={data.staff_id} staffName={data.staff_name}/>:null}</>:null}
 </section>;
}
