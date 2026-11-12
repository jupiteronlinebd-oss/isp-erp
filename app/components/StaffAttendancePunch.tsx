import {useEffect,useState} from "react";
import {allowedPunches,type HrmPunchName} from "../lib/hrm-punch-state";
type Attendance={id:number;date:string;check_in:string|null;check_out:string|null;status:string;gross_hours:number;break_minutes:number;work_hours:number;overtime_hours:number};
type Punch={id:number;occurred_at:string;punch_type:string;source:string;processing_status:string};
const localMonth=()=>new Date(Date.now()+21600000).toISOString().slice(0,7);
const pane:React.CSSProperties={background:"white",border:"1px solid #dfe7ee",borderRadius:13,padding:18};
const btn:React.CSSProperties={border:0,borderRadius:9,padding:"12px 16px",color:"white",fontWeight:750,cursor:"pointer",fontSize:14};
export default function MyMobileAttendance({compact=false,onRecorded}:{compact?:boolean;onRecorded?:()=>void}={}){
 const [month,setMonth]=useState(localMonth),[attendance,setAttendance]=useState<Attendance[]>([]),[punches,setPunches]=useState<Punch[]>([]);
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[ready,setReady]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [activePunch,setActivePunch]=useState<HrmPunchName|null>(null);
 async function reload(){
  setLoading(true);setReady(false);
  try{
   const r=await fetch("/api/hrm/attendance?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"});
   const data=await r.json();
   if(!r.ok||!data.success)throw Error(r.status===403?"HRM Attendance permission is not enabled for your Staff role. Ask Admin to grant hrm.attendance.self.":data.error||"Could not load attendance");
   setAttendance(data.attendance||[]);setPunches(data.punches||[]);setReady(true);
  }catch(e){setError(e instanceof Error?e.message:"Could not load attendance");setAttendance([]);setPunches([]);setReady(false);}
  finally{setLoading(false);}
 }
 useEffect(()=>{void reload();},[month]);
 // A real user click initiates a fresh camera permission request and one frame capture.
 // No background camera, stored browser selfie or separate Open Camera / Capture buttons.
 async function captureFreshSelfie():Promise<{blob:Blob;capturedAt:number}>{
  if(!navigator.mediaDevices?.getUserMedia)throw Error("Front camera is unavailable on this device.");
  let stream:MediaStream|null=null;
  const video=document.createElement("video");
  video.muted=true;video.playsInline=true;video.autoplay=true;
  try{
   stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:720},height:{ideal:720}},audio:false});
   video.srcObject=stream;
   await video.play();
   for(let n=0;n<20&&(!video.videoWidth||!video.videoHeight);n++){
    await new Promise<void>(resolve=>setTimeout(resolve,100));
   }
   if(!video.videoWidth||!video.videoHeight)throw Error("Front camera is not ready; please try again.");
   await new Promise<void>(resolve=>setTimeout(resolve,250));
   const canvas=document.createElement("canvas"),scale=Math.min(1,640/video.videoWidth);
   canvas.width=Math.max(1,Math.floor(video.videoWidth*scale));
   canvas.height=Math.max(1,Math.floor(video.videoHeight*scale));
   const context=canvas.getContext("2d");
   if(!context)throw Error("Camera capture is unavailable.");
   context.drawImage(video,0,0,canvas.width,canvas.height);
   const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error("Could not take a selfie.")),"image/jpeg",0.75));
   if(blob.size<3000||blob.size>650000)throw Error("Selfie image must be a valid JPEG under 650 KB. Please try again.");
   return {blob,capturedAt:Date.now()};
  }finally{
   stream?.getTracks().forEach(track=>track.stop());
   video.pause();video.srcObject=null;
  }
 }
 function coords():Promise<GeolocationPosition>{
  return new Promise((resolve,reject)=>{
   if(!navigator.geolocation){reject(Error("Mobile GPS is unavailable."));return;}
   navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,maximumAge:0,timeout:15000});
  });
 }
 async function submit(punch:HrmPunchName){
  if(busy)return;
  setBusy(true);setActivePunch(punch);setError("");setNotice("");
  try{
   const {blob,capturedAt}=await captureFreshSelfie();
   const fix=await coords();
   const body=new FormData();
   body.set("punch_type",punch);body.set("latitude",String(fix.coords.latitude));body.set("longitude",String(fix.coords.longitude));
   body.set("accuracy",String(fix.coords.accuracy));body.set("position_timestamp",String(fix.timestamp));
   body.set("selfie_captured_at",String(capturedAt));body.set("selfie",new File([blob],"attendance-selfie.jpg",{type:"image/jpeg"}));
   const r=await fetch("/api/hrm/attendance",{method:"POST",credentials:"same-origin",body});
   const data=await r.json();
   if(!r.ok||!data.success)throw Error(data.error||"Attendance was not recorded");
   setNotice((data.message||"Attendance recorded")+" · "+(data.location||"Approved Site")+" · "+(data.requires_review?"HR review pending":"Saved"));
   await reload();onRecorded?.();
  }catch(e){setError(e instanceof Error?e.message:"Camera/GPS verification failed. Allow access and retry.");}
  finally{setBusy(false);setActivePunch(null);}
 }
 const today=new Date(Date.now()+21600000).toISOString().slice(0,10);
 const todayRow=attendance.find(row=>row.date===today);
 const todaysEvents=punches.filter(p=>p.occurred_at.slice(0,10)===today);
 const availability=allowedPunches(todayRow,todaysEvents);
 const controls=[
  {name:"check_in" as const,label:"Check In",color:"#07836f"},
  {name:"check_out" as const,label:"Check Out",color:"#234963"},
  {name:"break_start" as const,label:"Lunch Out",color:"#ac6b20"},
  {name:"break_end" as const,label:"Lunch In",color:"#216b86"}
 ];
 return <main style={{maxWidth:1050,width:"100%",margin:compact?"0":"0 auto",display:"grid",gap:compact?10:15,color:"#173047"}}>
   {!compact?<header><div style={{fontSize:12,color:"#64748b"}}>JupiterBD ERP / HR &amp; Payroll / Staff Self Service</div><h1 style={{fontSize:25,margin:"5px 0"}}>My Mobile Attendance</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>GPS + live front-camera selfie · permission-based staff attendance · Bangladesh local time</p></header>:null}
   {error?<p role="alert" style={{...pane,color:"#a12626",borderColor:"#edb7b7"}}>{error}</p>:null}
   {notice?<p role="status" style={{...pane,color:"#087443",borderColor:"#aedfca"}}>{notice}</p>:null}
   <section aria-label="My daily attendance punches" style={{...pane,padding:compact?12:18}}>
    <h2 style={{fontSize:compact?16:18,margin:"0 0 8px"}}>{compact?"My Attendance · Check-in / Lunch / Check-out":"Check-in / Lunch Out / Lunch In / Check-out"}</h2>
    <p style={{fontSize:12,color:"#516779",margin:"5px 0 10px"}}>বোতাম চাপলে নতুন Selfie ও GPS স্বয়ংক্রিয়ভাবে যাচাই হবে; প্রথমবার ফোন Camera/Location অনুমতি চাইতে পারে। নির্ধারিত অফিস লোকেশনের বাইরে Punch গ্রহণ হবে না।</p>
    <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:9}}>
     {controls.map(control=>{
      const enabled=ready&&!loading&&!busy&&month===localMonth()&&availability[control.name];
      return <button key={control.name} type="button" aria-label={control.label}
       disabled={!enabled} aria-disabled={!enabled} onClick={()=>void submit(control.name)}
       style={{...btn,background:control.color,opacity:enabled?1:0.36,cursor:enabled?"pointer":"not-allowed",minHeight:49,padding:"10px 8px"}}>
       {busy&&activePunch===control.name?"Verifying…":control.label}
      </button>;
     })}
    </div>
    {loading?<p role="status" style={{fontSize:12,color:"#64748b"}}>Loading today's attendance…</p>:null}
    {!loading&&month!==localMonth()?<p role="status" style={{fontSize:12,color:"#64748b"}}>আজকের Punch দিতে চলতি মাস নির্বাচন করুন। পুরোনো মাস দেখার সময় বোতাম Disabled থাকে।</p>:null}
    {!loading&&todayRow?.check_out?<p role="status" style={{fontSize:12,color:"#087443",margin:"8px 0 0"}}>আজকের Check Out সম্পন্ন হয়েছে। চারটি বোতামই এখন Disabled থাকবে।</p>:null}
    {!loading&&!todayRow?.check_out&&todaysEvents.some(p=>p.processing_status==="pending")?<p role="status" style={{fontSize:12,color:"#a16207",margin:"8px 0 0"}}>আগের Punch HR Review-এ আছে। অনুমোদন না হওয়া পর্যন্ত নতুন Punch বন্ধ থাকবে।</p>:null}
   </section>
   {!compact?<section style={pane}>
    <div style={{display:"flex",gap:10,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap"}}><h2 style={{fontSize:17,margin:0}}>My Attendance History</h2><input aria-label="Attendance month" type="month" value={month} onChange={e=>setMonth(e.target.value)} style={{padding:"9px 12px",borderRadius:8,border:"1px solid #cedbe5"}}/></div>
    {loading?<p style={{fontSize:12,color:"#64748b"}}>Loading attendance…</p>:null}
    <div style={{overflowX:"auto",marginTop:12}}><table style={{minWidth:620,width:"100%",borderCollapse:"collapse",fontSize:12}}><thead><tr style={{background:"#f0f4f8",textAlign:"left"}}>{["Date","Check-in","Check-out","Gross Hours","Lunch (min)","Net Work","Overtime","Status"].map(h=><th key={h} style={{padding:10}}>{h}</th>)}</tr></thead><tbody>{attendance.map(a=><tr key={a.id} style={{borderBottom:"1px solid #e6edf3"}}><td style={{padding:10}}>{a.date}</td><td style={{padding:10}}>{a.check_in||"—"}</td><td style={{padding:10}}>{a.check_out||"—"}</td><td style={{padding:10}}>{Number(a.gross_hours||0).toFixed(2)}</td><td style={{padding:10}}>{Number(a.break_minutes||0).toFixed(0)}</td><td style={{padding:10}}>{Number(a.work_hours||0).toFixed(2)}</td><td style={{padding:10}}>{Number(a.overtime_hours||0).toFixed(2)}</td><td style={{padding:10}}>{a.status}</td></tr>)}{!attendance.length?<tr><td colSpan={8} style={{padding:16,color:"#64748b"}}>No attendance this month.</td></tr>:null}</tbody></table></div>
    <div style={{display:"flex",gap:14,flexWrap:"wrap",marginTop:10,fontSize:13}}><a href="/modules/hrm-attendance-history" style={{color:"#136892",fontWeight:700}}>View GPS, Selfie &amp; Device Source History</a><a href="/modules/leave" style={{color:"#136892",fontWeight:700}}>My Leave Requests</a></div>
   </section>:<div style={{fontSize:12,textAlign:"right"}}><a href="/modules/hrm-my-attendance" style={{color:"#0e6291",fontWeight:750}}>View my detailed attendance history →</a></div>}
  </main>;
}
