import {useEffect,useState} from "react";
type HrDoc={id:number;staff_id:number;document_type:string;title:string;notes:string|null;original_filename:string;content_type:string;byte_size:number;expires_on:string|null;created_at:string;uploaded_by:number;archived_at:string|null;purge_state:string};
type PurgeFlow={doc:HrDoc;stage:number;challengeId:string;preview:string;blockers:string[]};
type Payload={success:boolean;staff:{id:number;name:string};documents:HrDoc[];canUpload:boolean;canView:boolean;canDownload:boolean;canIdentity:boolean;canPermanentDelete?:boolean;maxFileBytes:number;error?:string};
const types=[["photo","Profile Photo"],["cv","CV / Resume"],["certificate","Certificate"],["educational","Educational"],["training","Training"],["experience","Experience"],["appointment_letter","Appointment Letter"],["employment_contract","Employment Contract"],["national_id","National ID"],["identity","Other Identity"],["other","Other HR Document"]] as const;
const input:React.CSSProperties={width:"100%",minWidth:0,boxSizing:"border-box",padding:"10px 11px",border:"1px solid #c9d5e1",borderRadius:8,background:"#fff",fontSize:13};
const btn:React.CSSProperties={background:"#153f5e",color:"#fff",border:0,borderRadius:8,padding:"10px 12px",fontSize:13,fontWeight:750,cursor:"pointer"};
export default function StaffDocumentsPanel({staffId,staffName}:{staffId:number;staffName?:string}){
 const [data,setData]=useState<Payload|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [type,setType]=useState("photo"),[title,setTitle]=useState("Profile Photo"),[file,setFile]=useState<File|null>(null),[notes,setNotes]=useState(""),[expires,setExpires]=useState("");
 const [restricted,setRestricted]=useState(false);
 const [purgeFlow,setPurgeFlow]=useState<PurgeFlow|null>(null),[purgeReason,setPurgeReason]=useState(""),[purgeTyped,setPurgeTyped]=useState(""),[purgePassword,setPurgePassword]=useState("");
 async function load(){
  try{
   const r=await fetch("/api/hrm/staff-documents?staff_id="+staffId,{credentials:"same-origin",cache:"no-store"});
   if(r.status===401||r.status===403){setRestricted(true);setData(null);return;}
   const j=await r.json() as Payload;
   if(!r.ok||!j.success)throw Error(j.error||"Staff documents unavailable");
   setData(j);setError("");setRestricted(false);
  }catch(e){setError(e instanceof Error?e.message:"Unable to load staff documents");}
 }
 useEffect(()=>{setData(null);setFile(null);setError("");setNotice("");setPurgeFlow(null);setPurgeReason("");setPurgePassword("");void load();},[staffId]);
 const changeType=(v:string)=>{setType(v);setTitle(types.find(x=>x[0]===v)?.[1]||v)};
 async function upload(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!file)return;setBusy(true);setError("");setNotice("");
  try{
   const form=new FormData();form.set("staff_id",String(staffId));form.set("document_type",type);form.set("title",title.trim());
   form.set("notes",notes);form.set("expires_on",expires);form.set("file",file);
   const r=await fetch("/api/hrm/staff-documents",{method:"POST",credentials:"same-origin",body:form});
   const j=await r.json();
   if(!r.ok||!j.success)throw Error(j.error||"Private HR file upload failed");
   setNotice("Private document uploaded. Download and view permissions remain enforced.");
   setFile(null);setNotes("");setExpires("");await load();
  }catch(e){setError(e instanceof Error?e.message:"Upload failed");}finally{setBusy(false);}
 }
 async function adminPost(payload:Record<string,unknown>){
  const r=await fetch("/api/admin/permanent-delete",{method:"POST",credentials:"same-origin",
   headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});
  const j=await r.json() as {success:boolean;error?:string;message?:string;challenge_id?:string;stage?:number};
  if(!r.ok||!j.success)throw Error(j.error||"Administrator operation failed");
  return j;
 }
 async function changeArchive(doc:HrDoc,operation:"archive"|"restore"){
  setBusy(true);setError("");setNotice("");
  try{
   const j=await adminPost({operation,document_id:doc.id});
   setNotice(j.message||"Saved");setPurgeFlow(null);await load();
  }catch(e){setError(e instanceof Error?e.message:"Archive update failed")}finally{setBusy(false)}
 }
 async function openPurge(doc:HrDoc){
  setBusy(true);setError("");setNotice("");setPurgePassword("");setPurgeTyped("");setPurgeReason("");
  try{
   const r=await fetch("/api/admin/permanent-delete?document_id="+doc.id,{credentials:"same-origin",cache:"no-store"});
   const j=await r.json() as {success:boolean;error?:string;scope?:string;blockers?:string[]};
   if(!r.ok||!j.success)throw Error(j.error||"Deletion impact preview unavailable");
   setPurgeFlow({doc,stage:-1,challengeId:"",preview:j.scope||"",blockers:j.blockers||[]});
  }catch(e){setError(e instanceof Error?e.message:"Unable to review deletion")}finally{setBusy(false)}
 }
 async function purgeNext(){
  if(!purgeFlow)return;setBusy(true);setError("");setNotice("");
  try{
   if(purgeFlow.stage===-1){
    const j=await adminPost({operation:"begin",document_id:purgeFlow.doc.id,reason:purgeReason.trim()});
    if(!j.challenge_id)throw Error("Challenge token missing");
    setPurgeFlow(x=>x?{...x,challengeId:j.challenge_id||"",stage:0}:x);
   }else if(purgeFlow.stage<3){
    const acks=["REVIEWED IMPACT","ACCEPT IRREVERSIBLE LOSS","UNDERSTAND BACKUP RETENTION"];
    const j=await adminPost({operation:"advance",document_id:purgeFlow.doc.id,
     challenge_id:purgeFlow.challengeId,acknowledgement:acks[purgeFlow.stage]});
    setPurgeFlow(x=>x?{...x,stage:j.stage??x.stage}:x);
   }else{
    const j=await adminPost({operation:"commit",document_id:purgeFlow.doc.id,
     challenge_id:purgeFlow.challengeId,typed_confirmation:purgeTyped,password:purgePassword});
    setPurgeFlow(null);setPurgeReason("");setPurgeTyped("");setPurgePassword("");
    setNotice(j.message||"Selected document permanently deleted");await load();
   }
  }catch(e){setError(e instanceof Error?e.message:"Permanent-delete step failed")}
  finally{setBusy(false);setPurgePassword("")}
 }
 if(restricted)return null;
 return <section style={{background:"#fff",border:"1px solid #d9e3ec",borderRadius:12,padding:15,display:"grid",gap:12,minWidth:0}}>
  <h3 style={{fontSize:18,margin:0}}>Employee Photo, CV &amp; Documents · {staffName||data?.staff.name||"Staff"}</h3>
  <p style={{fontSize:12,color:"#64748b",margin:0}}>Private photo, CV, certificates, educational and employment records. View, Upload and Download are separately permission-controlled and logged. Max 8 MB per file.</p>
  {error?<p role="alert" style={{margin:0,color:"#aa2929",fontSize:13}}>{error}</p>:null}
  {notice?<p role="status" style={{margin:0,color:"#087443",fontSize:13}}>{notice}</p>:null}
  {data?.canUpload?<form onSubmit={e=>void upload(e)} style={{padding:12,background:"#f4f8fc",borderRadius:9,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(195px,1fr))",gap:9}}>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>Document category
    <select style={input} value={type} onChange={e=>changeType(e.target.value)}>
     {types.filter(x=>data.canIdentity||!["national_id","identity"].includes(x[0])).map(([v,n])=><option key={v} value={v}>{n}</option>)}
    </select></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>Document title
    <input required maxLength={150} style={input} value={title} onChange={e=>setTitle(e.target.value)}/></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>Document file
    <input required type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.docx" style={input} onChange={e=>setFile(e.target.files?.[0]||null)}/></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>Expiry date (optional)
    <input type="date" style={input} value={expires} onChange={e=>setExpires(e.target.value)}/></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,gridColumn:"1/-1"}}>HR description (optional)
    <textarea rows={2} maxLength={1000} style={input} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
   <button type="submit" disabled={busy||!file||!title.trim()} style={{...btn,opacity:busy||!file?0.5:1,justifySelf:"start"}}>{busy?"Uploading…":"Upload Private Document"}</button>
  </form>:null}
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(230px,1fr))",gap:10}}>
   {(data?.documents||[]).map(d=><article key={d.id} style={{border:"1px solid #dce6ef",borderRadius:10,padding:11,minWidth:0,display:"grid",gap:8}}>
    {d.document_type==="photo"&&!d.archived_at&&d.content_type.startsWith("image/")?<img src={"/api/hrm/staff-document/"+d.id} alt="Staff profile" style={{width:"100%",maxHeight:180,objectFit:"contain",borderRadius:8,background:"#f2f6f9"}}/>:null}
    <div><strong style={{fontSize:14}}>{d.title}</strong><div style={{fontSize:11,color:"#64748b",overflowWrap:"anywhere"}}>{d.document_type.replaceAll("_"," ")} · {d.original_filename}</div></div>
    {d.notes?<p style={{fontSize:12,margin:0,overflowWrap:"anywhere"}}>{d.notes}</p>:null}
    <div style={{fontSize:11,color:"#64748b"}}>{Math.round(d.byte_size/1024)} KB · {d.created_at}{d.expires_on?" · Expires "+d.expires_on:""}</div>
    {d.archived_at?<div style={{fontSize:12,fontWeight:700,color:d.purge_state==="purging"?"#a33b35":"#9a6700"}}>{d.purge_state==="purging"?"Purge pending — file locked":"Archived — access disabled"}</div>:null}
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
     {!d.archived_at?<a target="_blank" rel="noopener noreferrer" href={"/api/hrm/staff-document/"+d.id} style={{...btn,textDecoration:"none",background:"#e1f1fa",color:"#155a80",padding:"8px 12px"}}>View</a>:null}
     {!d.archived_at&&data?.canDownload?<a href={"/api/hrm/staff-document/"+d.id+"?download=1"} style={{...btn,textDecoration:"none",padding:"8px 12px"}}>Download</a>:null}
     {data?.canPermanentDelete&&d.purge_state==="active"?<button type="button" disabled={busy} onClick={()=>void changeArchive(d,d.archived_at?"restore":"archive")}
      style={{...btn,background:d.archived_at?"#147d64":"#776d32",padding:"8px 12px"}}>{d.archived_at?"Restore":"Archive"}</button>:null}
     {data?.canPermanentDelete&&d.archived_at&&["photo","cv"].includes(d.document_type)?
      <button type="button" disabled={busy} onClick={()=>void openPurge(d)} style={{...btn,background:"#9b2533",padding:"8px 12px"}}>{d.purge_state==="purging"?"Retry Purge (after challenge expiry)…":"Permanent Delete…"}</button>:null}
     {data?.canPermanentDelete&&d.archived_at&&!["photo","cv"].includes(d.document_type)?
      <span style={{fontSize:11,color:"#a16c11"}}>Retention-locked: no permanent delete adapter</span>:null}
    </div>
   </article>)}
  </div>
  {purgeFlow?<section style={{border:"2px solid #ae3845",borderRadius:10,padding:15,background:"#fffaf8",display:"grid",gap:10}}>
   <strong style={{color:"#952430"}}>Admin Permanent Delete · {purgeFlow.doc.title} · Document #{purgeFlow.doc.id}</strong>
   {purgeFlow.stage===-1?<div style={{display:"grid",gap:8}}>
    <p style={{margin:0,fontSize:13}}>Impact preview: {purgeFlow.preview}</p>
    {purgeFlow.blockers.map((x,i)=><p key={i} style={{fontSize:12,color:"#992e38",margin:0}}>{x}</p>)}
    <label style={{fontSize:12,fontWeight:700}}>Reason for permanent removal (10–500 characters)
     <textarea style={input} rows={2} minLength={10} maxLength={500} value={purgeReason} onChange={e=>setPurgeReason(e.target.value)}/>
    </label>
    <p style={{fontSize:12,margin:0}}>A fresh 15-minute, admin-bound challenge is required. No previously granted approval can delete a different document.</p>
   </div>:null}
   {purgeFlow.stage===0?<p style={{fontSize:13,margin:0}}><strong>Warning 1/4 — Scope:</strong> This removes the selected archived HR document and its private R2 object. Review its document ID, staff owner and linked impact. Other files must remain untouched.</p>:null}
   {purgeFlow.stage===1?<p style={{fontSize:13,margin:0}}><strong>Warning 2/4 — Irreversible:</strong> This cannot be undone through Restore. Verify the correct record; its current R2 file will be erased.</p>:null}
   {purgeFlow.stage===2?<p style={{fontSize:13,margin:0}}><strong>Warning 3/4 — Backup retention:</strong> Historical backups and legally retained records are not deleted instantly. Current object purge does not prove eradication from every historical snapshot.</p>:null}
   {purgeFlow.stage===3?<div style={{display:"grid",gap:8}}>
    <p style={{fontSize:13,margin:0}}><strong>Warning 4/4 — Final authorization:</strong> Re-enter the current Admin password and type exactly <code>DELETE DOCUMENT {purgeFlow.doc.id}</code>. This confirmation applies only to the indicated document.</p>
    <label style={{fontSize:12,fontWeight:700}}>Typed confirmation<input autoComplete="off" style={input} value={purgeTyped} onChange={e=>setPurgeTyped(e.target.value)} /></label>
    <label style={{fontSize:12,fontWeight:700}}>Admin password<input type="password" autoComplete="current-password" style={input} value={purgePassword} onChange={e=>setPurgePassword(e.target.value)} /></label>
   </div>:null}
   <div style={{display:"flex",gap:9,flexWrap:"wrap"}}>
    <button type="button" disabled={busy||purgeFlow.blockers.length>0||
     (purgeFlow.stage===-1&&purgeReason.trim().length<10)||
     (purgeFlow.stage===3&&(purgeTyped!=="DELETE DOCUMENT "+purgeFlow.doc.id||!purgePassword))}
     style={{...btn,background:"#aa2934",opacity:busy?0.5:1}}
     onClick={()=>void purgeNext()}>{busy?"Validating…":purgeFlow.stage===-1?"Start four confirmations":purgeFlow.stage===3?"PERMANENTLY DELETE":"I acknowledge warning "+(purgeFlow.stage+1)+"/4"}</button>
    <button type="button" disabled={busy} style={{...btn,background:"#64748b"}} onClick={()=>{setPurgeFlow(null);setPurgePassword("");setPurgeTyped("");}}>Cancel (no deletion)</button>
   </div>
  </section>:null}
  {data&&!data.documents.length?<p style={{fontSize:12,color:"#64748b",margin:0}}>No documents attached to this employee.</p>:null}
 </section>;
}
