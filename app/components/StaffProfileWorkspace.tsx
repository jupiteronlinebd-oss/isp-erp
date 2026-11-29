import { UnifiedSearchBar } from "./UnifiedSearchBar";
import {useEffect,useMemo,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Staff={id:number;name:string;email:string;role:string;is_active:number;department?:string|null};
type Doc={id:number;document_type:string;title:string;original_filename:string;content_type:string;byte_size:number;notes:string|null;created_at:string};
type Permission={permission_key:string;module:string;action:string;description:string|null;effective:boolean;override_allowed:number|null;role_granted:number};
type Location={id:number;name:string;branch_id?:number};
const panel:React.CSSProperties={border:"1px solid #d8e4ec",background:"#fff",borderRadius:12,padding:14,minWidth:0};
const field:React.CSSProperties={minWidth:0,width:"100%",border:"1px solid #cad9e4",borderRadius:8,padding:"10px 11px",boxSizing:"border-box",fontSize:13,background:"#fff",color:"#163247"};
const button:React.CSSProperties={border:0,borderRadius:8,padding:"10px 12px",background:"#154664",color:"#fff",fontSize:12,fontWeight:800,cursor:"pointer"};
const tabs=["Documents","Permissions","Login & Security","Activity Log","Branch / POP"] as const;
type Tab=typeof tabs[number];
async function api(url:string,init?:RequestInit){const r=await fetch(url,{credentials:"same-origin",cache:"no-store",...init});const data=await r.json() as Record<string, any>;if(!r.ok||!data.success)throw Error(data.error||"This operation is not permitted");return data;}
function post(url:string,payload:unknown){return api(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});}
export default function StaffProfileWorkspace({staff,onChanged,onClose}:{staff:Staff;onChanged?:()=>void;onClose:()=>void}){
 const {t}=useUiLanguage();
 const [tab,setTab]=useState<Tab>("Documents"),[data,setData]=useState<any>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 const [file,setFile]=useState<File|null>(null),[docType,setDocType]=useState("cv"),[docTitle,setDocTitle]=useState(""),[docNotes,setDocNotes]=useState("");
 const [permModule,setPermModule]=useState(""),[permissionSearch,setPermissionSearch]=useState(""),[overrides,setOverrides]=useState<Record<string,string>>({});
 const [loginId,setLoginId]=useState(""),[oneTimePassword,setOneTimePassword]=useState("");
 const [branch,setBranch]=useState(""),[pop,setPop]=useState("");
 async function refresh(){
  setData(null);setError("");
  const link=tab==="Documents"?"/api/hrm/staff-documents?staff_id="+staff.id:
   tab==="Permissions"?"/api/hrm/staff-permissions?staff_id="+staff.id:
   tab==="Login & Security"?"/api/hrm/staff-account?staff_id="+staff.id:
   tab==="Activity Log"?"/api/hrm/staff-activity?staff_id="+staff.id:
   "/api/hrm/staff-onboarding";
  try{const d=await api(link);setData(d);if(tab==="Login & Security")setLoginId(d.staff.login_id||"");}
  catch(e){setError(e instanceof Error?e.message:"Cannot access employee details");}
 }
 useEffect(()=>{setNotice("");setOneTimePassword("");void refresh();},[staff.id,tab]);
 async function perform(run:()=>Promise<any>,success?:()=>void){
  setBusy(true);setError("");setNotice("");
  try{const res=await run();setNotice(res.message||"Saved");success?.();await refresh();}
  catch(e){setError(e instanceof Error?e.message:"Operation failed");}
  finally{setBusy(false);}
 }
 const perms=useMemo(()=>(data?.permissions||[]) as Permission[],[data]);
 const modules=useMemo(()=>[...new Set(perms.map(p=>p.module))].sort(),[perms]);
 const visiblePerms=perms.filter(p=>(!permModule||p.module===permModule)&&[p.permission_key,p.description||"",p.action].join(" ").toLowerCase().includes(permissionSearch.toLowerCase()));
 return <section style={{...panel,display:"grid",gap:12}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"start",gap:10,flexWrap:"wrap"}}>
   <div><h2 style={{fontSize:18,margin:0}}>{t("Employee Details")} · {staff.name}</h2>
    <p style={{fontSize:12,margin:"4px 0",color:"#61788a"}}>{t("Staff #")}{staff.id} · {staff.department||"—"} · {t(staff.is_active?"Active":"Inactive")}</p></div>
   <button type="button" onClick={onClose} style={{...button,background:"#e8eff5",color:"#26425a"}}>{t("Close")}</button>
  </header>
  <nav aria-label={t("Employee detail tabs")} style={{display:"flex",flexWrap:"wrap",gap:6}}>
   {tabs.map(tabLabel=><button type="button" key={tabLabel} aria-pressed={tab===tabLabel} onClick={()=>setTab(tabLabel)}
    style={{...button,background:tab===tabLabel?"#144363":"#eaf2f8",color:tab===tabLabel?"#fff":"#244a65",fontSize:12}}>{t(tabLabel)}</button>)}
  </nav>
  {error?<p role="alert" style={{margin:0,fontSize:13,color:"#a22626",border:"1px solid #fac5c5",borderRadius:8,padding:10}}>{t(error)}</p>:null}
  {notice?<p role="status" style={{margin:0,fontSize:13,color:"#137451",padding:10,border:"1px solid #c3e8d1",borderRadius:8}}>{t(notice)}</p>:null}
  {tab==="Documents"&&data?<div style={{display:"grid",gap:10}}>
   <p style={{fontSize:12,color:"#5a7081",margin:0}}>{t("Photo, CV, Certificate, Education, Contract and identity files are stored privately. View and Download require separate permissions. Identity files require an additional permission.")}</p>
   {data.canUpload?<form onSubmit={e=>{e.preventDefault();if(!file)return;void perform(async()=>{
    const body=new FormData();body.set("staff_id",String(staff.id));body.set("file",file);body.set("document_type",docType);body.set("title",docTitle||file.name);body.set("notes",docNotes);
    return api("/api/hrm/staff-documents",{method:"POST",body});
   },()=>{setFile(null);setDocTitle("");setDocNotes("");});}} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:9,alignItems:"end"}}>
    <label style={{fontSize:12,display:"grid",gap:4}}>{t("Document category")}
     <select style={field} value={docType} onChange={e=>setDocType(e.target.value)}>
      {["photo","cv","certificate","appointment_letter","employment_contract","training","experience","educational","national_id","other"].map(k=><option value={k} key={k}>{k.replaceAll("_"," ")}</option>)}
     </select></label>
    <label style={{fontSize:12,display:"grid",gap:4}}>{t("Title")}<input style={field} value={docTitle} maxLength={150} onChange={e=>setDocTitle(e.target.value)} placeholder={t("CV / Training certificate")}/></label>
    <label style={{fontSize:12,display:"grid",gap:4}}>{t("Choose file (8 MB maximum)")}<input type="file" style={field} accept=".jpg,.jpeg,.png,.webp,.pdf,.docx" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>
    <label style={{fontSize:12,display:"grid",gap:4}}>{t("Notes")}<input style={field} maxLength={1000} value={docNotes} onChange={e=>setDocNotes(e.target.value)}/></label>
    <button style={button} disabled={!file||busy}>{busy?t("Uploading…"):t("Upload Document")}</button>
   </form>:null}
   <div style={{display:"grid",gap:8}}>
    {(data.documents||[] as Doc[]).map((d:Doc)=><div key={d.id} style={{border:"1px solid #e3eaf2",borderRadius:8,padding:10,display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap",alignItems:"center"}}>
     <div><strong style={{fontSize:13}}>{d.title}</strong><div style={{fontSize:11,color:"#60778b"}}>{t(d.document_type.replaceAll("_"," "))} · {d.original_filename} · {(d.byte_size/1024).toFixed(1)} KB</div></div>
     <div style={{display:"flex",gap:8}}>
      {data.canView?<a href={"/api/hrm/staff-document/"+d.id} target="_blank" rel="noopener noreferrer" style={{...button,textDecoration:"none",background:"#e4f0f8",color:"#13517d"}}>{t("View")}</a>:null}
      {data.canDownload?<a href={"/api/hrm/staff-document/"+d.id+"?download=1"} style={{...button,textDecoration:"none"}}>{t("Download")}</a>:null}
     </div>
    </div>)}
    {!data.documents?.length?<p style={{color:"#64748b",fontSize:13}}>{t("No employee documents uploaded yet.")}</p>:null}
   </div>
  </div>:null}
  {tab==="Permissions"&&data?<div style={{display:"grid",gap:10}}>
   <p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Each ERP module and Dashboard Card uses the selected employee's effective permission. Inherit follows role settings; Allow or Deny overrides only this employee.")}</p>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:8}}>
    <label style={{fontSize:12}}>{t("Module")}<select style={field} value={permModule} onChange={e=>setPermModule(e.target.value)}><option value="">{t("All modules")}</option>{modules.map(m=><option value={m} key={m}>{m}</option>)}</select></label>
    <label style={{fontSize:12}}>{t("Find permission")}<UnifiedSearchBar value={permissionSearch} onQuery={value => setPermissionSearch(value)} placeholder={t("dashboard.cards / export / read / write")} /></label>
   </div>
   <div style={{display:"grid",gap:7,maxHeight:480,overflowY:"auto"}}>
    {visiblePerms.map(p=><div key={p.permission_key} style={{border:"1px solid #dde6ee",padding:9,borderRadius:8,display:"flex",justifyContent:"space-between",gap:10,alignItems:"center",flexWrap:"wrap"}}>
     <div style={{minWidth:130,flex:"1 1 280px"}}><strong style={{fontSize:12}}>{p.permission_key}</strong><div style={{color:"#6b8291",fontSize:11}}>{p.description} · {t("Effective")} {t(p.effective?"Allow":"Deny")}</div></div>
     <div style={{display:"flex",gap:6,alignItems:"center"}}>
      <select aria-label={p.permission_key+" override"} style={{...field,width:105}} disabled={!data.canManage||busy}
       value={overrides[p.permission_key]??(p.override_allowed===null?"inherit":p.override_allowed===1?"allow":"deny")}
       onChange={e=>setOverrides(v=>({...v,[p.permission_key]:e.target.value}))}>
       <option value="inherit">{t("Inherit")}</option><option value="allow">{t("Allow")}</option><option value="deny">{t("Deny")}</option>
      </select>
      {data.canManage?<button style={button} disabled={busy} onClick={()=>void perform(()=>post("/api/hrm/staff-permissions",{staff_id:staff.id,permission_key:p.permission_key,mode:overrides[p.permission_key]??(p.override_allowed===null?"inherit":p.override_allowed===1?"allow":"deny")}))}>{t("Save")}</button>:null}
     </div>
    </div>)}
   </div>
  </div>:null}
  {tab==="Login & Security"&&data?<div style={{display:"grid",gap:10}}>
   <p style={{fontSize:12,color:"#60778b",margin:0}}>{t("Changing the login alias, resetting credentials or disabling login revokes prior sessions. Employee Code and past HR/payroll data remain unchanged.")}</p>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:8}}>
    <div style={{...panel,padding:11}}><strong>{t("Login")}</strong><p style={{fontSize:12}}>{t(data.staff?.login_enabled?"Enabled":"Disabled")} · {t(data.staff?.has_password?"Password configured":"No password")} · {t(data.staff?.is_active?"Employed":"HR Inactive")}</p></div>
    <label style={{display:"grid",gap:5,fontSize:12}}>{t("Login ID alias")}<input style={field} value={loginId} onChange={e=>setLoginId(e.target.value)} disabled={!data.canManage}/></label>
   </div>
   {data.canManage?<div style={{display:"flex",flexWrap:"wrap",gap:8}}>
    <button style={button} disabled={busy} onClick={()=>void perform(()=>post("/api/hrm/staff-account",{staff_id:staff.id,operation:"set_login_id",login_id:loginId}))}>{t("Save Login ID")}</button>
    <button style={{...button,background:"#376b7c"}} disabled={busy} onClick={()=>void perform(()=>post("/api/hrm/staff-account",{staff_id:staff.id,operation:"clear_login_id"}))}>{t("Use Email Instead")}</button>
    <button style={{...button,background:data.staff?.login_enabled?"#ab3b35":"#147a5c"}} disabled={busy} onClick={()=>void perform(()=>post("/api/hrm/staff-account",{staff_id:staff.id,operation:"set_login_enabled",enabled:!Boolean(data.staff?.login_enabled)}))}>{t(data.staff?.login_enabled?"Disable Login":"Enable Login")}</button>
    <button style={{...button,background:"#7c4a87"}} disabled={busy} onClick={()=>void perform(async()=>{const result=await post("/api/hrm/staff-account",{staff_id:staff.id,operation:"reset_password"});setOneTimePassword(result.one_time_password||"");return result;})}>{t("Regenerate Password")}</button>
    <button style={{...button,background:"#495f79"}} disabled={busy} onClick={()=>void perform(()=>post("/api/hrm/staff-account",{staff_id:staff.id,operation:"revoke_sessions"}))}>{t("Logout All Sessions")}</button>
   </div>:null}
   {oneTimePassword?<div style={{...panel,borderColor:"#af63b0"}}><strong>{t("New password — visible once only")}</strong><p style={{fontSize:13,overflowWrap:"anywhere",fontFamily:"monospace"}}>{oneTimePassword}</p><button style={button} onClick={()=>{void navigator.clipboard?.writeText(oneTimePassword);}}>{t("Copy securely")}</button><p style={{fontSize:11}}>{t("Do not save this password in public notes, screenshots or messages. Share through an approved secure channel.")}</p></div>:null}
  </div>:null}
  {tab==="Activity Log"&&data?<div style={{display:"grid",gap:10}}>
   <h3 style={{fontSize:15,margin:0}}>{t("Login and location history")}</h3>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:560,fontSize:12,borderCollapse:"collapse"}}><thead><tr><th>{t("Date")}</th><th>{t("Event")}</th><th>{t("IP")}</th><th>{t("GPS")}</th></tr></thead><tbody>
    {(data.login_events||[]).map((e:any)=><tr key={e.id} style={{borderBottom:"1px solid #e6edf4"}}><td style={{padding:7}}>{e.created_at}</td><td style={{padding:7}}>{e.event_type}</td><td style={{padding:7}}>{e.ip_address||"—"}</td><td style={{padding:7}}>{e.latitude!=null&&e.longitude!=null?<a href={"https://www.google.com/maps?q="+e.latitude+","+e.longitude} target="_blank" rel="noopener noreferrer">{t("View Map")}</a>:"—"}</td></tr>)}
   </tbody></table></div>
   <h3 style={{fontSize:15,margin:0}}>{t("ERP activity audit")}</h3>
   <div style={{display:"grid",gap:6}}>{(data.activity||[]).map((e:any)=><p key={e.id} style={{fontSize:12,margin:0,padding:8,background:"#f4f7fb",borderRadius:7}}>{e.created_at} · {e.action} · {e.actor_name||"System"}</p>)}</div>
  </div>:null}
  {tab==="Branch / POP"&&data?<div style={{display:"grid",gap:10}}>
   <p style={{margin:0,fontSize:12,color:"#617789"}}>{t("Main Admin can assign across all branches. Authorized Branch/POP HR can assign only within the scopes granted to them.")}</p>
   {data.canAssign?<div style={{display:"flex",flexWrap:"wrap",gap:9,alignItems:"end"}}>
    <label style={{flex:"1 1 180px",fontSize:12}}>{t("Branch")}<select style={field} value={branch} onChange={e=>{setBranch(e.target.value);setPop("");}}><option value="">{t("Choose branch")}</option>{(data.branches||[] as Location[]).map((b:Location)=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <label style={{flex:"1 1 180px",fontSize:12}}>{t("POP (optional)")}<select style={field} value={pop} onChange={e=>setPop(e.target.value)}><option value="">{t("Entire branch")}</option>{(data.pops||[] as Location[]).filter((p:Location)=>String(p.branch_id)===branch).map((p:Location)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <button style={button} disabled={busy||!branch} onClick={()=>void perform(()=>post("/api/hrm/staff-onboarding",{op:"assign",staff_id:staff.id,branch_id:Number(branch),pop_id:pop?Number(pop):null}),onChanged)}>{t("Assign Staff")}</button>
   </div>:null}
   <p style={{fontSize:12,color:"#64748b"}}>{t("Assignments are additive. Existing staff access remains unchanged until a separately authorized scope removal.")}</p>
  </div>:null}
 </section>;
}
