import { useEffect, useRef, useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs){
 const s=await getStaffSession(context.cloudflare.env as AuthEnv,request);
 if(!s)throw new Response("Authentication required",{status:401});
 if(!hasPermission(s,"hrm.attendance.self"))throw new Response("Ask your administrator to enable HRM → My Mobile Attendance permission for your Staff role.",{status:403});
 return {staffName:s.name,staffId:s.staffId};
}
type Attendance={id:number;date:string;check_in:string|null;check_out:string|null;status:string;gross_hours:number;break_minutes:number;work_hours:number;overtime_hours:number};
type Punch={id:number;occurred_at:string;punch_type:string;source:string;processing_status:string};
const localMonth=()=>new Date(Date.now()+21600000).toISOString().slice(0,7);
const pane:React.CSSProperties={background:"white",border:"1px solid #dfe7ee",borderRadius:13,padding:18};
const btn:React.CSSProperties={border:0,borderRadius:9,padding:"12px 16px",color:"white",fontWeight:750,cursor:"pointer",fontSize:14};
export default function MyMobileAttendance({compact=false,onRecorded}:{compact?:boolean;onRecorded?:()=>void}={}){
 const [month,setMonth]=useState(localMonth),[attendance,setAttendance]=useState<Attendance[]>([]),[punches,setPunches]=useState<Punch[]>([]);
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [cameraOpen,setCameraOpen]=useState(false),[photo,setPhoto]=useState<Blob|null>(null),[capturedAt,setCapturedAt]=useState(0),[preview,setPreview]=useState("");
 const videoRef=useRef<HTMLVideoElement|null>(null),streamRef=useRef<MediaStream|null>(null);
 useEffect(()=>{return()=>{streamRef.current?.getTracks().forEach(track=>track.stop());};},[]);
 useEffect(()=>{return()=>{if(preview)URL.revokeObjectURL(preview);};},[preview]);
 useEffect(()=>{if(cameraOpen&&videoRef.current&&streamRef.current){videoRef.current.srcObject=streamRef.current;void videoRef.current.play().catch(()=>{});}},[cameraOpen]);
 async function reload(){
  setLoading(true);
  try{
   const r=await fetch("/api/hrm/attendance?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"});
   const data=await r.json();
   if(!r.ok||!data.success)throw Error(r.status===403?"HRM Attendance permission is not enabled for your Staff role. Ask Admin to grant hrm.attendance.self.":data.error||"Could not load attendance");
   setAttendance(data.attendance||[]);setPunches(data.punches||[]);
  }catch(e){setError(e instanceof Error?e.message:"Could not load attendance");setAttendance([]);}
  finally{setLoading(false);}
 }
 useEffect(()=>{void reload();},[month]);
 function stopCamera(){streamRef.current?.getTracks().forEach(track=>track.stop());streamRef.current=null;setCameraOpen(false);}
 async function openCamera(){
  setError("");setNotice("");setPhoto(null);setCapturedAt(0);setPreview("");
  try{
   if(!navigator.mediaDevices?.getUserMedia)throw Error("Front camera is unavailable on this device.");
   stopCamera();
   streamRef.current=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:720},height:{ideal:720}},audio:false});
   setCameraOpen(true);
  }catch(e){stopCamera();setError(e instanceof Error?e.message:"Camera permission is required.");}
 }
 function capture(){
  const video=videoRef.current;
  if(!video?.videoWidth||!video.videoHeight){setError("Camera is not ready. Please retry.");return;}
  const canvas=document.createElement("canvas"),scale=Math.min(1,640/video.videoWidth);
  canvas.width=Math.max(1,Math.floor(video.videoWidth*scale));canvas.height=Math.max(1,Math.floor(video.videoHeight*scale));
  const ctx=canvas.getContext("2d");if(!ctx){setError("Camera capture is not supported.");return;}
  ctx.drawImage(video,0,0,canvas.width,canvas.height);
  canvas.toBlob(blob=>{
   if(!blob||blob.size<3000||blob.size>650000){setError("Could not take a valid JPEG under 650 KB. Try again.");return;}
   stopCamera();setPhoto(blob);setCapturedAt(Date.now());setPreview(URL.createObjectURL(blob));setError("");
  },"image/jpeg",0.75);
 }
 function coords():Promise<GeolocationPosition>{
  return new Promise((resolve,reject)=>{
   if(!navigator.geolocation){reject(Error("Mobile GPS is unavailable."));return;}
   navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,maximumAge:0,timeout:15000});
  });
 }
 async function submit(punch:"check_in"|"check_out"|"break_start"|"break_end"){
  if(!photo||!capturedAt||Date.now()-capturedAt>120000){setError("Attendance দেওয়ার আগে নতুন Selfie তুলুন (২ মিনিটের মধ্যে)।");return;}
  setBusy(true);setError("");setNotice("");
  try{
   const fix=await coords();
   const body=new FormData();
   body.set("punch_type",punch);body.set("latitude",String(fix.coords.latitude));body.set("longitude",String(fix.coords.longitude));
   body.set("accuracy",String(fix.coords.accuracy));body.set("position_timestamp",String(fix.timestamp));
   body.set("selfie_captured_at",String(capturedAt));body.set("selfie",new File([photo],"attendance-selfie.jpg",{type:"image/jpeg"}));
   const r=await fetch("/api/hrm/attendance",{method:"POST",credentials:"same-origin",body});
   const data=await r.json();
   if(!r.ok||!data.success)throw Error(data.error||"Attendance was not recorded");
   setNotice((data.message||"Attendance recorded")+" · "+(data.location||"Approved Site")+" · "+(data.requires_review?"HR review pending":"Saved"));
   setPhoto(null);setCapturedAt(0);setPreview("");
   await reload();onRecorded?.();
  }catch(e){setError(e instanceof Error?e.message:"GPS attendance failed. Check location permission and try again.");}
  finally{setBusy(false);}
 }
 const today=new Date(Date.now()+21600000).toISOString().slice(0,10);
 const todayRow=attendance.find(row=>row.date===today);
 const todaysEvents=punches.filter(p=>p.occurred_at.slice(0,10)===today&&p.processing_status==="processed").slice().reverse();
 let lunchOpen=false;
 for(const p of todaysEvents){if(p.punch_type==="break_start")lunchOpen=true; if(p.punch_type==="break_end")lunchOpen=false;}
 return <main style={{maxWidth:1050,width:"100%",margin:compact?"0":"0 auto",display:"grid",gap:compact?10:15,color:"#173047"}}>
   {!compact?<header><div style={{fontSize:12,color:"#64748b"}}>JupiterBD ERP / HR &amp; Payroll / Staff Self Service</div><h1 style={{fontSize:25,margin:"5px 0"}}>My Mobile Attendance</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>GPS + live front-camera selfie · permission-based staff attendance · Bangladesh local time</p></header>:null}
   {error?<p role="alert" style={{...pane,color:"#a12626",borderColor:"#edb7b7"}}>{error}</p>:null}
   {notice?<p role="status" style={{...pane,color:"#087443",borderColor:"#aedfca"}}>{notice}</p>:null}
   <section aria-label="My daily attendance punches" style={{...pane,padding:compact?12:18}}>
    <h2 style={{fontSize:compact?16:18,margin:"0 0 8px"}}>{compact?"My Attendance · Check-in / Lunch / Check-out":"Check-in / Lunch Out / Lunch In / Check-out"}</h2>
    <p style={{fontSize:13,color:"#516779"}}>প্রতিটি Check-in, Lunch Out, Lunch In ও Check-out-এর জন্য নতুন Selfie এবং GPS Location লাগবে। Lunch Out থেকে Lunch In পর্যন্ত Break Time বেতন ও Overtime-এর কার্যঘণ্টা থেকে বাদ যাবে। Selfie ও Location শুধু অনুমোদিত HR ব্যবহারকারী দেখতে পারবেন।</p>
    <div style={{display:"grid",gap:12,justifyItems:"start"}}>
     {!cameraOpen?<button type="button" disabled={busy} style={{...btn,background:"#654090"}} onClick={()=>void openCamera()}>{photo?"Retake Selfie":"Open Front Camera · Take Selfie"}</button>:null}
     {cameraOpen?<div style={{display:"grid",gap:9,justifyItems:"start"}}><video ref={videoRef} muted playsInline autoPlay style={{width:"min(100%,350px)",borderRadius:10,background:"#1a3446",maxHeight:340,objectFit:"cover"}}/><div style={{display:"flex",gap:9}}><button style={{...btn,background:"#654090"}} type="button" onClick={capture}>Capture</button><button style={{...btn,background:"#6b7280"}} type="button" onClick={stopCamera}>Close</button></div></div>:null}
     {photo&&preview?<figure style={{margin:0}}><img src={preview} alt="Captured attendance selfie" style={{width:180,maxWidth:"100%",height:180,objectFit:"cover",borderRadius:10}}/><figcaption style={{fontSize:12,color:"#168050",marginTop:4}}>Fresh selfie captured · valid for 2 minutes</figcaption></figure>:null}
     <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10,width:"100%"}}>
      <button type="button" disabled={!photo||busy||cameraOpen||Boolean(todayRow?.check_in)} onClick={()=>void submit("check_in")} style={{...btn,background:"#07836f",opacity:!photo||busy?0.5:1}}>GPS + Selfie Check-in</button>
      <button type="button" disabled={!photo||busy||cameraOpen||!todayRow?.check_in||lunchOpen||Boolean(todayRow?.check_out)} onClick={()=>void submit("break_start")} style={{...btn,background:"#ac6b20",opacity:!photo||busy?0.5:1}}>GPS + Selfie Lunch Out</button>
      <button type="button" disabled={!photo||busy||cameraOpen||!lunchOpen||Boolean(todayRow?.check_out)} onClick={()=>void submit("break_end")} style={{...btn,background:"#216b86",opacity:!photo||busy?0.5:1}}>GPS + Selfie Lunch In</button>
      <button type="button" disabled={!photo||busy||cameraOpen||!todayRow?.check_in||lunchOpen||Boolean(todayRow?.check_out)} onClick={()=>void submit("check_out")} style={{...btn,background:"#234963",opacity:!photo||busy?0.5:1}}>GPS + Selfie Check-out</button>
     </div>
    </div>
   </section>
   {!compact?<section style={pane}>
    <div style={{display:"flex",gap:10,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap"}}><h2 style={{fontSize:17,margin:0}}>My Attendance History</h2><input aria-label="Attendance month" type="month" value={month} onChange={e=>setMonth(e.target.value)} style={{padding:"9px 12px",borderRadius:8,border:"1px solid #cedbe5"}}/></div>
    {loading?<p style={{fontSize:12,color:"#64748b"}}>Loading attendance…</p>:null}
    <div style={{overflowX:"auto",marginTop:12}}><table style={{minWidth:620,width:"100%",borderCollapse:"collapse",fontSize:12}}><thead><tr style={{background:"#f0f4f8",textAlign:"left"}}>{["Date","Check-in","Check-out","Gross Hours","Lunch (min)","Net Work","Overtime","Status"].map(h=><th key={h} style={{padding:10}}>{h}</th>)}</tr></thead><tbody>{attendance.map(a=><tr key={a.id} style={{borderBottom:"1px solid #e6edf3"}}><td style={{padding:10}}>{a.date}</td><td style={{padding:10}}>{a.check_in||"—"}</td><td style={{padding:10}}>{a.check_out||"—"}</td><td style={{padding:10}}>{Number(a.gross_hours||0).toFixed(2)}</td><td style={{padding:10}}>{Number(a.break_minutes||0).toFixed(0)}</td><td style={{padding:10}}>{Number(a.work_hours||0).toFixed(2)}</td><td style={{padding:10}}>{Number(a.overtime_hours||0).toFixed(2)}</td><td style={{padding:10}}>{a.status}</td></tr>)}{!attendance.length?<tr><td colSpan={8} style={{padding:16,color:"#64748b"}}>No attendance this month.</td></tr>:null}</tbody></table></div>
    <div style={{display:"flex",gap:14,flexWrap:"wrap",marginTop:10,fontSize:13}}><a href="/modules/hrm-attendance-history" style={{color:"#136892",fontWeight:700}}>View GPS, Selfie &amp; Device Source History</a><a href="/modules/leave" style={{color:"#136892",fontWeight:700}}>My Leave Requests</a></div>
   </section>:<div style={{fontSize:12,textAlign:"right"}}><a href="/modules/hrm-my-attendance" style={{color:"#0e6291",fontWeight:750}}>View my detailed attendance history →</a></div>}
  </main>;
}
