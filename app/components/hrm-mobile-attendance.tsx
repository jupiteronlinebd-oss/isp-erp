import {useEffect,useRef,useState} from "react";
type Attendance={id:number;date:string;check_in:string|null;check_out:string|null;gross_hours?:number;break_minutes?:number;work_hours:number;overtime_hours:number;status:string};
type Event={id:number;occurred_at:string;punch_type:string;source:string;processing_status:string;selfie_id:number|null};
const blue="#123b59",button:React.CSSProperties={border:0,borderRadius:9,padding:"11px 14px",fontSize:13,fontWeight:750,cursor:"pointer",color:"#fff"};
const card:React.CSSProperties={background:"#fff",border:"1px solid #dce5ee",borderRadius:12,padding:16};
const banglaTime=(s:string|null|undefined)=>s?s.replace("T"," ").replace("+06:00",""):"—";
export default function MobileAttendancePanel(){
 const [cameraOpen,setCameraOpen]=useState(false),[photo,setPhoto]=useState<Blob|null>(null),[photoUrl,setPhotoUrl]=useState(""),[capturedAt,setCapturedAt]=useState(0);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 const [month,setMonth]=useState(()=>new Date(Date.now()+6*3600000).toISOString().slice(0,7)),[rows,setRows]=useState<Attendance[]>([]),[events,setEvents]=useState<Event[]>([]);
 const videoRef=useRef<HTMLVideoElement>(null),streamRef=useRef<MediaStream|null>(null);
 const closeCamera=()=>{streamRef.current?.getTracks().forEach(t=>t.stop());streamRef.current=null;setCameraOpen(false);};
 const clearSelfie=()=>{setPhoto(null);setPhotoUrl("");setCapturedAt(0);};
 useEffect(()=>()=>{streamRef.current?.getTracks().forEach(t=>t.stop());},[]);
 useEffect(()=>{if(!photoUrl)return;return()=>URL.revokeObjectURL(photoUrl);},[photoUrl]);
 async function load(){
  const r=await fetch("/api/hrm/attendance?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"});
  const data=await r.json();if(!r.ok||!data.success)throw new Error(data.error||"Cannot read own attendance");
  setRows(data.attendance||[]);setEvents(data.events||[]);
 }
 useEffect(()=>{let active=true;void load().then(()=>{if(active)setError("");}).catch(e=>{if(active)setError(e.message||"Attendance unavailable");});return()=>{active=false;};},[month]);
 async function openCamera(){
  setError("");clearSelfie();closeCamera();
  try{
   if(!navigator.mediaDevices?.getUserMedia)throw Error("This browser cannot access a selfie camera. Use HTTPS and allow Camera permission.");
   const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:"user",width:{ideal:640},height:{ideal:480}}});
   streamRef.current=stream;setCameraOpen(true);
   await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
   if(videoRef.current){videoRef.current.srcObject=stream;await videoRef.current.play();}
  }catch(e){closeCamera();setError(e instanceof Error?e.message:"Unable to open camera");}
 }
 async function capture(){
  const v=videoRef.current;
  if(!v||!v.videoWidth||!v.videoHeight){setError("Camera image is not ready. Please retry.");return;}
  const canvas=document.createElement("canvas"),ratio=Math.min(1,640/v.videoWidth);
  canvas.width=Math.max(1,Math.round(v.videoWidth*ratio));canvas.height=Math.max(1,Math.round(v.videoHeight*ratio));
  const context=canvas.getContext("2d");if(!context){setError("Selfie capture unsupported");return;}
  context.drawImage(v,0,0,canvas.width,canvas.height);
  const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/jpeg",0.77));
  if(!blob||blob.size<1024||blob.size>524288){setError("Selfie is too large or invalid. Retake the photo.");return;}
  setPhoto(blob);setPhotoUrl(URL.createObjectURL(blob));setCapturedAt(Date.now());closeCamera();setNotice("Selfie captured. Choose your attendance action within two minutes.");
 }
 async function punch(kind:"check_in"|"break_start"|"break_end"|"check_out"){
  setNotice("");setError("");
  if(!photo||Date.now()-capturedAt>120000){setError("প্রতিটি Attendance Punch-এর আগে নতুন Selfie তুলুন (২ মিনিটের মধ্যে)।");return;}
  if(!navigator.geolocation){setError("Location permission is required for Mobile Attendance.");return;}
  setBusy(true);
  navigator.geolocation.getCurrentPosition(async location=>{
   try{
    const data=new FormData();
    data.set("punch_type",kind);
    data.set("latitude",String(location.coords.latitude));
    data.set("longitude",String(location.coords.longitude));
    data.set("accuracy",String(location.coords.accuracy));
    data.set("position_timestamp",String(location.timestamp));
    data.set("selfie_captured_at",String(capturedAt));
    data.set("selfie",photo,"attendance-selfie.jpg");
    const r=await fetch("/api/hrm/attendance",{method:"POST",body:data,credentials:"same-origin"});
    const result=await r.json();if(!r.ok||!result.success)throw Error(result.error||"Punch rejected");
    setNotice(result.message+" · "+(result.location||"")+" · selfie stored privately");
    clearSelfie();await load();
   }catch(e){setError(e instanceof Error?e.message:"Attendance could not be recorded");}finally{setBusy(false);}
  },e=>{setBusy(false);setError(e.code===1?"GPS Location Permission Allow করুন।":"GPS Position পাওয়া যায়নি, আবার চেষ্টা করুন।");},{enableHighAccuracy:true,maximumAge:0,timeout:15000});
 }
 const today=new Date(Date.now()+6*3600000).toISOString().slice(0,10);
 const todayRow=rows.find(r=>r.date===today);
 const todayEvents=events.filter(e=>e.occurred_at.slice(0,10)===today);
 const last=events.filter(e=>e.processing_status==="processed").filter(e=>e.occurred_at.slice(0,10)===today).slice(0,1)[0];
 const breakOpen=last?.punch_type==="break_start";
 const checkedOut=Boolean(todayRow?.check_out);
 return <section style={{...card,display:"grid",gap:13,color:"#173047"}}>
  <div><h2 style={{fontSize:18,margin:0}}>My Mobile GPS + Selfie Attendance</h2><p style={{fontSize:12,color:"#64748b",lineHeight:1.6,margin:"6px 0 0"}}>
   Permission-based individual staff attendance. Each Punch requires a fresh front-camera selfie and accurate GPS within an approved HR location. Punch records, selfies and location evidence are private; no biometric face recognition is performed.</p></div>
  {notice?<p role="status" style={{margin:0,padding:11,background:"#eafaf2",color:"#087443",borderRadius:8,fontSize:12}}>{notice}</p>:null}
  {error?<p role="alert" style={{margin:0,padding:11,background:"#fff0ef",color:"#b42318",borderRadius:8,fontSize:12}}>{error}</p>:null}
  <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"start"}}>
   <div style={{width:230,maxWidth:"100%",display:"grid",gap:8}}>
    {cameraOpen?<video ref={videoRef} playsInline muted autoPlay style={{width:"100%",maxHeight:200,objectFit:"cover",borderRadius:10,background:"#162c3e"}}/>:photoUrl?<img src={photoUrl} alt="Fresh attendance selfie preview" style={{width:"100%",maxHeight:200,objectFit:"cover",borderRadius:10}}/>:<div style={{height:150,borderRadius:10,background:"#eef4f9",display:"grid",placeItems:"center",fontSize:12,color:"#52677a"}}>Selfie required before each Punch</div>}
    {cameraOpen?<div style={{display:"flex",gap:6}}><button disabled={busy} onClick={()=>void capture()} style={{...button,flex:1,background:"#087f83"}}>Take Selfie</button><button onClick={closeCamera} style={{...button,background:"#64748b"}}>Cancel</button></div>:<button disabled={busy} onClick={()=>void openCamera()} style={{...button,background:"#123b59"}}>{photo?"Retake Selfie":"Open Front Camera"}</button>}
   </div>
   <div style={{display:"grid",gap:8,flex:"1 1 350px"}}>
    <strong style={{fontSize:13}}>Today's actions · {today}</strong>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(132px,1fr))",gap:8}}>
     <button disabled={busy||!photo||Boolean(todayRow?.check_in)} onClick={()=>void punch("check_in")} style={{...button,background:"#07806d"}}>Check-in</button>
     <button disabled={busy||!photo||!todayRow?.check_in||breakOpen||checkedOut} onClick={()=>void punch("break_start")} style={{...button,background:"#af6f22"}}>Lunch Out</button>
     <button disabled={busy||!photo||!breakOpen||checkedOut} onClick={()=>void punch("break_end")} style={{...button,background:"#236b81"}}>Lunch In</button>
     <button disabled={busy||!photo||!todayRow?.check_in||breakOpen||checkedOut} onClick={()=>void punch("check_out")} style={{...button,background:"#253b59"}}>Check-out</button>
    </div>
    <p style={{fontSize:12,color:"#566c80",margin:0}}>Lunch Out → Lunch In counts as break, excluded from net working hours and overtime. Check-in from another verified device can count as today's initial punch; the server checks the consolidated attendance.</p>
    <p style={{fontSize:12,color:"#64748b",margin:0}}>Today: {todayRow?.gross_hours??0} gross hours · {todayRow?.break_minutes??0} break minutes · {todayRow?.work_hours??0} net work hours · {todayEvents.length} mobile punches</p>
   </div>
  </div>
  <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}><strong style={{fontSize:14}}>My Attendance History</strong><input aria-label="Attendance history month" type="month" value={month} onChange={e=>setMonth(e.target.value)} style={{border:"1px solid #cfdce7",borderRadius:7,padding:7,fontSize:12}}/><a href="/modules/hrm-attendance-history" style={{fontSize:12,color:"#14688b",fontWeight:700}}>View source history</a></div>
  <div style={{overflowX:"auto"}}><table style={{borderCollapse:"collapse",width:"100%",minWidth:700,fontSize:12}}><thead><tr style={{background:"#f1f6fa",textAlign:"left"}}>{["Date","Check-in","Check-out","Gross","Lunch","Net Work","Status"].map(x=><th key={x} style={{padding:9}}>{x}</th>)}</tr></thead><tbody>{rows.map(x=><tr key={x.id} style={{borderBottom:"1px solid #e7edf3"}}><td style={{padding:9}}>{x.date}</td><td style={{padding:9}}>{banglaTime(x.check_in)}</td><td style={{padding:9}}>{banglaTime(x.check_out)}</td><td style={{padding:9}}>{Number(x.gross_hours||0).toFixed(2)}h</td><td style={{padding:9}}>{Number(x.break_minutes||0).toFixed(0)}m</td><td style={{padding:9}}>{Number(x.work_hours||0).toFixed(2)}h</td><td style={{padding:9}}>{x.status}</td></tr>)}{!rows.length?<tr><td colSpan={7} style={{padding:14,color:"#64748b"}}>No attendance records in this month.</td></tr>:null}</tbody></table></div>
  {!!events.length&&<div style={{overflowX:"auto"}}><h3 style={{fontSize:14}}>My Mobile Punch & Selfie Evidence</h3><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:510}}><thead><tr style={{background:"#f1f6fa",textAlign:"left"}}>{["BDT Time","Punch","Result","Photo"].map(x=><th key={x} style={{padding:9}}>{x}</th>)}</tr></thead><tbody>{events.filter(x=>x.source==="Mobile GPS").map(x=><tr key={x.id} style={{borderBottom:"1px solid #edf2f6"}}><td style={{padding:9}}>{banglaTime(x.occurred_at)}</td><td style={{padding:9}}>{x.punch_type.replace("_"," ")}</td><td style={{padding:9}}>{x.processing_status}</td><td style={{padding:9}}>{x.selfie_id?<a href={"/api/hrm/attendance-selfie/"+x.selfie_id} target="_blank" rel="noreferrer" style={{color:"#126d96",fontWeight:700}}>Private selfie</a>:"—"}</td></tr>)}</tbody></table></div>}
 </section>;
}
