import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type HrDoc={id:number;staff_id:number;document_type:string;title:string;notes:string|null;original_filename:string;content_type:string;byte_size:number;expires_on:string|null;created_at:string;uploaded_by:number};
type Payload={success:boolean;staff:{id:number;name:string};documents:HrDoc[];canUpload:boolean;canView:boolean;canDownload:boolean;canIdentity:boolean;maxFileBytes:number;error?:string};
const types=[["photo","Profile Photo"],["cv","CV / Resume"],["certificate","Certificate"],["educational","Educational"],["training","Training"],["experience","Experience"],["appointment_letter","Appointment Letter"],["employment_contract","Employment Contract"],["national_id","National ID"],["identity","Other Identity"],["other","Other HR Document"]] as const;
const input:React.CSSProperties={width:"100%",minWidth:0,boxSizing:"border-box",padding:"10px 11px",border:"1px solid #c9d5e1",borderRadius:8,background:"#fff",fontSize:13};
const btn:React.CSSProperties={background:"#153f5e",color:"#fff",border:0,borderRadius:8,padding:"10px 12px",fontSize:13,fontWeight:750,cursor:"pointer"};
export default function StaffDocumentsPanel({staffId,staffName}:{staffId:number;staffName?:string}){
 const {t}=useUiLanguage();
 const [data,setData]=useState<Payload|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [type,setType]=useState("photo"),[title,setTitle]=useState("Profile Photo"),[file,setFile]=useState<File|null>(null),[notes,setNotes]=useState(""),[expires,setExpires]=useState("");
 const [restricted,setRestricted]=useState(false);
 async function load(){
  try{
   const r=await fetch("/api/hrm/staff-documents?staff_id="+staffId,{credentials:"same-origin",cache:"no-store"});
   if(r.status===401||r.status===403){setRestricted(true);setData(null);return;}
   const j=await r.json() as Payload;
   if(!r.ok||!j.success)throw Error(j.error||"Staff documents unavailable");
   setData(j);setError("");setRestricted(false);
  }catch(e){setError(e instanceof Error?e.message:"Unable to load staff documents");}
 }
 useEffect(()=>{setData(null);setFile(null);setError("");setNotice("");void load();},[staffId]);
 const changeType=(v:string)=>{setType(v);setTitle(types.find(x=>x[0]===v)?.[1]||v)};
 async function upload(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!file)return;setBusy(true);setError("");setNotice("");
  try{
   const form=new FormData();form.set("staff_id",String(staffId));form.set("document_type",type);form.set("title",title.trim());
   form.set("notes",notes);form.set("expires_on",expires);form.set("file",file);
   const r=await fetch("/api/hrm/staff-documents",{method:"POST",credentials:"same-origin",body:form});
   const j=await r.json() as Record<string, any>;
   if(!r.ok||!j.success)throw Error(j.error||"Private HR file upload failed");
   setNotice("Private document uploaded. Download and view permissions remain enforced.");
   setFile(null);setNotes("");setExpires("");await load();
  }catch(e){setError(e instanceof Error?e.message:"Upload failed");}finally{setBusy(false);}
 }
 if(restricted)return null;
 return <section style={{background:"#fff",border:"1px solid #d9e3ec",borderRadius:12,padding:15,display:"grid",gap:12,minWidth:0}}>
  <h3 style={{fontSize:18,margin:0}}>{t("Employee Photo, CV & Documents")} · {staffName||data?.staff.name||t("Staff")}</h3>
  <p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Private photo, CV, certificates, educational and employment records. View, Upload and Download are separately permission-controlled and logged. Max 8 MB per file.")}</p>
  {error?<p role="alert" style={{margin:0,color:"#aa2929",fontSize:13}}>{t(error)}</p>:null}
  {notice?<p role="status" style={{margin:0,color:"#087443",fontSize:13}}>{t(notice)}</p>:null}
  {data?.canUpload?<form onSubmit={e=>void upload(e)} style={{padding:12,background:"#f4f8fc",borderRadius:9,display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(195px,1fr))",gap:9}}>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("Document category")}
    <select style={input} value={type} onChange={e=>changeType(e.target.value)}>
     {types.filter(x=>data.canIdentity||!["national_id","identity"].includes(x[0])).map(([v,n])=><option key={v} value={v}>{t(n)}</option>)}
    </select></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("Document title")}
    <input required maxLength={150} style={input} value={title} onChange={e=>setTitle(e.target.value)}/></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("Document file")}
    <input required type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.docx" style={input} onChange={e=>setFile(e.target.files?.[0]||null)}/></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("Expiry date (optional)")}
    <input type="date" style={input} value={expires} onChange={e=>setExpires(e.target.value)}/></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,gridColumn:"1/-1"}}>{t("HR description (optional)")}
    <textarea rows={2} maxLength={1000} style={input} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
   <button type="submit" disabled={busy||!file||!title.trim()} style={{...btn,opacity:busy||!file?0.5:1,justifySelf:"start"}}>{busy?t("Uploading…"):t("Upload Private Document")}</button>
  </form>:null}
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(230px,1fr))",gap:10}}>
   {(data?.documents||[]).map(d=><article key={d.id} style={{border:"1px solid #dce6ef",borderRadius:10,padding:11,minWidth:0,display:"grid",gap:8}}>
    {d.document_type==="photo"&&d.content_type.startsWith("image/")?<img src={"/api/hrm/staff-document/"+d.id} alt="Staff profile" style={{width:"100%",maxHeight:180,objectFit:"contain",borderRadius:8,background:"#f2f6f9"}}/>:null}
    <div><strong style={{fontSize:14}}>{d.title}</strong><div style={{fontSize:11,color:"#64748b",overflowWrap:"anywhere"}}>{t(d.document_type.replaceAll("_"," "))} · {d.original_filename}</div></div>
    {d.notes?<p style={{fontSize:12,margin:0,overflowWrap:"anywhere"}}>{d.notes}</p>:null}
    <div style={{fontSize:11,color:"#64748b"}}>{Math.round(d.byte_size/1024)} KB · {d.created_at}{d.expires_on?" · "+t("Expires")+" "+d.expires_on:""}</div>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
     <a target="_blank" rel="noopener noreferrer" href={"/api/hrm/staff-document/"+d.id} style={{...btn,textDecoration:"none",background:"#e1f1fa",color:"#155a80",padding:"8px 12px"}}>{t("View")}</a>
     {data?.canDownload?<a href={"/api/hrm/staff-document/"+d.id+"?download=1"} style={{...btn,textDecoration:"none",padding:"8px 12px"}}>{t("Download")}</a>:null}
    </div>
   </article>)}
  </div>
  {data&&!data.documents.length?<p style={{fontSize:12,color:"#64748b",margin:0}}>{t("No documents attached to this employee.")}</p>:null}
 </section>;
}
