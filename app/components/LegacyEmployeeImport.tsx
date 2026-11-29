import { UnifiedSearchBar } from "./UnifiedSearchBar";
import {useEffect,useMemo,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Legacy={
 id:number;employee_code:string;employee_name:string;mobile:string|null;office_phone:string|null;
 comment:string|null;department:string|null;designation:string|null;position_name:string|null;
 original_profile_url:string|null;linked_staff_id:number|null;review_status:string;
 imported_at:string;linked_name:string|null;linked_active:number|null;
};
type Summary={total:number;created_inactive:number;existing_linked:number;possible_match:number;pending:number};
type Data={success:boolean;rows:Legacy[];summary:Summary;canManage:boolean;error?:string;message?:string};
const box:React.CSSProperties={background:"#fff",border:"1px solid #d9e5ed",borderRadius:13,padding:15,minWidth:0};
const button:React.CSSProperties={border:0,borderRadius:9,padding:"10px 14px",fontSize:13,fontWeight:750,background:"#174863",color:"white",cursor:"pointer"};
const input:React.CSSProperties={border:"1px solid #cedae5",background:"#fff",borderRadius:9,padding:"10px 12px",fontSize:13,minWidth:0,maxWidth:"100%",boxSizing:"border-box"};
export default function LegacyEmployeeImport(){
 const {t}=useUiLanguage();
 const [data,setData]=useState<Data|null>(null),[file,setFile]=useState<File|null>(null),[search,setSearch]=useState("");
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
 const [authorized,setAuthorized]=useState<boolean|null>(null);
 async function reload(){
  try{
   const r=await fetch("/api/hrm/legacy-employee-imports",{credentials:"same-origin",cache:"no-store"});
   if(r.status===403||r.status===401){setAuthorized(false);return;}
   const j=await r.json() as Data;
   if(!r.ok||!j.success)throw Error(j.error||"Cannot load previous employee imports");
   setAuthorized(true);setData(j);setError("");
  }catch(e){setAuthorized(true);setError(e instanceof Error?e.message:"Could not load imported employees");}
 }
 useEffect(()=>{void reload();},[]);
 const rows=useMemo(()=>(data?.rows||[]).filter(r=>
  [r.employee_code,r.employee_name,r.mobile,r.office_phone,r.department,r.position_name,r.designation,r.review_status]
  .join(" ").toLowerCase().includes(search.toLowerCase())),[data,search]);
 async function submit(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!file)return;
  setBusy(true);setMessage("");setError("");
  try{
   const body=new FormData();body.set("file",file);
   const r=await fetch("/api/hrm/legacy-employee-imports",{method:"POST",credentials:"same-origin",body});
   const j=await r.json() as Record<string, any>;
   if(!r.ok||!j.success)throw Error(j.error||"Employee import failed");
   const n=j.summary||{};
   setMessage(t("Imported")+": "+Number(n.created_inactive||0)+" "+t("inactive staff profiles")+"; "+Number(n.linked_existing||0)+" "+t("linked to existing accounts")+"; "+Number(n.possible_match||0)+" "+t("require HR identity review")+"; "+Number(n.already_imported||0)+" "+t("already imported")+".");
   setFile(null);
   const input=document.getElementById("hrm-private-legacy-file") as HTMLInputElement|null;if(input)input.value="";
   await reload();
  }catch(e){setError(e instanceof Error?e.message:"Import failed");}finally{setBusy(false);}
 }
 if(authorized===false)return null;
 return <section id="hrm-legacy-employee-import" style={{...box,display:"grid",gap:12}}>
  <style>{`@media(max-width:750px){.legacy-hrm-desktop{display:none!important}.legacy-hrm-mobile{display:grid!important;gap:10px}.legacy-hrm-import-form{display:grid!important;grid-template-columns:minmax(0,1fr)!important}.legacy-hrm-import-form button{width:100%}}`}</style>
  <header>
   <h2 style={{fontSize:18,margin:"0 0 5px"}}>{t("Legacy Employee Import")}</h2>
   <p style={{fontSize:12,margin:0,color:"#607789"}}>{t("Historical employee records from the older portal, imported privately. Newly created profiles stay")} <strong>{t("Inactive · No Login")}</strong> {t("until HR identity, employment and permission checks are completed. Existing staff, salary and attendance data remain unchanged.")}</p>
  </header>
  {error?<p role="alert" style={{padding:12,border:"1px solid #f6b9b9",borderRadius:8,color:"#a32626"}}>{t(error)}</p>:null}
  {message?<p role="status" style={{padding:12,border:"1px solid #a7e3bb",borderRadius:8,color:"#106d44"}}>{t(message)}</p>:null}
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:8}}>
   {([["Imported",data?.summary.total],["New Inactive",data?.summary.created_inactive],["Existing Matched",data?.summary.existing_linked],["Needs Review",data?.summary.possible_match]] as const)
     .map(([label,count])=><div key={label} style={{padding:12,background:"#f1f6fa",borderRadius:9}}>
      <div style={{fontSize:12,color:"#577083"}}>{t(label)}</div><strong style={{fontSize:23}}>{count??"—"}</strong>
     </div>)}
  </div>
  {data?.canManage?<form onSubmit={e=>void submit(e)} className="legacy-hrm-import-form" style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap",minWidth:0}}>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,flex:"1 1 240px",minWidth:0}}>{t("Import private Employee List (.csv)")}
    <input id="hrm-private-legacy-file" aria-label={t("Choose private legacy employee CSV")} type="file" accept=".csv,text/csv" required
     onChange={e=>setFile(e.target.files?.[0]||null)} style={{...input,width:"100%"}}/>
   </label>
   <button type="submit" disabled={!file||busy} style={{...button,opacity:!file||busy?0.55:1}}>
    {busy?t("Importing…"):t("Import Employees")}
   </button>
  </form>:null}
  <p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Expected CSV columns:")} <code>employee_code, name, mobile, office_phone, comment, department, designation, position_name, original_profile_url</code>. {t("Employee ID prevents repeated imports. A matching existing staff member is not overwritten.")}</p>
  <label style={{fontSize:12,fontWeight:700,display:"grid",gap:4}}>{t("Search imported records")}
   <UnifiedSearchBar value={search} onQuery={value => setSearch(value)} placeholder={t("Employee ID, name, department, phone or position")} />
  </label>
  <div className="legacy-hrm-mobile" style={{display:"none"}}>
   {rows.map(r=><article key={r.employee_code} style={{padding:12,border:"1px solid #e1e9ef",borderRadius:10,display:"grid",gap:8}}>
    <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
     <div><strong>{r.employee_name}</strong><div style={{fontSize:12,color:"#64748b"}}>{r.employee_code}</div></div>
     <span style={{fontSize:12,color:r.review_status==="possible_match"?"#ab6511":"#126d59",fontWeight:750}}>{t(r.review_status.replaceAll("_"," "))}</span>
    </div>
    <div style={{fontSize:12}}>{r.department||"—"} · {r.position_name||r.designation||"—"}</div>
    <div style={{fontSize:12}}>{t("Mobile:")} {r.mobile||"—"} · {t("Office:")} {r.office_phone||"—"}</div>
    {r.linked_staff_id?<div style={{fontSize:12}}>{t("ERP Staff #")}{r.linked_staff_id} · {t(r.linked_active?"Active":"Inactive")}</div>:null}
    {r.original_profile_url?<a href={r.original_profile_url} target="_blank" rel="noreferrer noopener" style={{fontSize:12}}>{t("Original profile reference")}</a>:null}
   </article>)}
  </div>
  <div className="legacy-hrm-desktop" style={{maxWidth:"100%",overflowX:"auto"}}>
   <table style={{borderCollapse:"collapse",minWidth:930,width:"100%",fontSize:12}}>
    <thead><tr style={{textAlign:"left",background:"#edf4f8"}}>{["Employee ID / Name","Mobile / Office","Department / Position","Status","ERP Link"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead>
    <tbody>{rows.map(r=><tr key={r.employee_code} style={{borderBottom:"1px solid #e4ebf2"}}>
     <td style={{padding:10}}><strong>{r.employee_name}</strong><div style={{color:"#63788a"}}>{r.employee_code}</div></td>
     <td style={{padding:10}}>{r.mobile||"—"}<div>{r.office_phone||"—"}</div></td>
     <td style={{padding:10}}>{r.department||"—"}<div>{r.position_name||r.designation||"—"}</div></td>
     <td style={{padding:10,fontWeight:700,color:r.review_status==="possible_match"?"#ab6511":"#126d59"}}>{t(r.review_status.replaceAll("_"," "))}</td>
     <td style={{padding:10}}>{r.linked_staff_id?t("ERP Staff #")+r.linked_staff_id+" · "+t(r.linked_active?"Active":"Inactive"):t("Needs identity review")}</td>
    </tr>)}</tbody>
   </table>
  </div>
  {!rows.length?<p style={{fontSize:12,color:"#64748b"}}>{t("No imported records yet. Upload your private employee CSV to stage the historical records in ERP.")}</p>:null}
 </section>;
}
