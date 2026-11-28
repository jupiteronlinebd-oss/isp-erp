import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Loc={id:number;name:string;branch_id?:number};
type Settings={success:boolean;canCreate:boolean;canAssign:boolean;branches:Loc[];pops:Loc[];error?:string};
const input:React.CSSProperties={padding:"10px 12px",border:"1px solid #cddce8",borderRadius:8,background:"#fff",width:"100%",minWidth:0,boxSizing:"border-box",fontSize:13};
const button:React.CSSProperties={border:0,borderRadius:8,padding:"11px 14px",fontSize:13,fontWeight:800,background:"#174b68",color:"#fff",cursor:"pointer"};
const initial={employee_code:"",name:"",phone:"",office_phone:"",department:"",designation:"",position_name:"",branch_id:"",pop_id:"",remarks:""};
export default function StaffOnboardingForm({onCreated}:{onCreated?:()=>void}){
 const {t}=useUiLanguage();
 const [meta,setMeta]=useState<Settings|null>(null),[show,setShow]=useState(false),[form,setForm]=useState(initial);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 useEffect(()=>{void fetch("/api/hrm/staff-onboarding",{credentials:"same-origin",cache:"no-store"})
  .then(async r=>{if(!r.ok)return null;return r.json() as Promise<Settings>})
  .then(v=>setMeta(v)).catch(()=>{});},[]);
 if(!meta?.canCreate)return null;
 async function submit(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(busy)return;setBusy(true);setError("");setNotice("");
  try{
   const payload={op:"create",...form,branch_id:Number(form.branch_id),pop_id:form.pop_id?Number(form.pop_id):null};
   const r=await fetch("/api/hrm/staff-onboarding",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const data=await r.json() as Record<string, any>;
   if(!r.ok||!data.success)throw Error(data.error||"Employee profile could not be created");
   setNotice(t("Employee added to selected Branch/POP as inactive HR profile.")+" #"+data.staff_id+" · "+data.employee_code);
   setForm(initial);onCreated?.();
  }catch(e){setError(e instanceof Error?e.message:"Failed to create employee");}finally{setBusy(false);}
 }
 return <section style={{background:"#fff",padding:15,borderRadius:13,border:"1px solid #dfebf2",display:"grid",gap:11}}>
  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
   <div><h2 style={{fontSize:17,margin:"0 0 4px"}}>{t("Add Employee / Staff")}</h2><p style={{fontSize:12,margin:0,color:"#66798a"}}>{t("Branch/POP scoped · no automatic login, salary, role escalation or attendance mutation")}</p></div>
   <button type="button" style={{...button,background:show?"#e8f1f5":"#174b68",color:show?"#26475e":"#fff"}} onClick={()=>setShow(v=>!v)}>{show?t("Close"):t("Add Employee")}</button>
  </div>
  {notice?<p role="status" style={{color:"#10724e",fontSize:12,margin:0}}>{t(notice)}</p>:null}
  {error?<p role="alert" style={{color:"#ab3333",fontSize:12,margin:0}}>{t(error)}</p>:null}
  {show?<form onSubmit={e=>void submit(e)} style={{display:"grid",gap:10}}>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(175px,1fr))",gap:10}}>
    {([
     ["Employee ID (optional)","employee_code"],["Full Name *","name"],["Mobile","phone"],
     ["Office Mobile","office_phone"],["Department *","department"],["Designation","designation"],
     ["Position","position_name"]
    ] as const).map(([title,key])=><label key={key} style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t(title)}
      <input style={input} required={key==="name"||key==="department"} value={form[key]} maxLength={key==="name"?150:100}
       onChange={e=>setForm(x=>({...x,[key]:e.target.value}))}/>
     </label>)}
    <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("Branch *")}<select style={input} required value={form.branch_id}
     onChange={e=>setForm(x=>({...x,branch_id:e.target.value,pop_id:""}))}><option value="">{t("Select Branch")}</option>{meta.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("POP (optional)")}<select style={input} value={form.pop_id}
      onChange={e=>setForm(x=>({...x,pop_id:e.target.value}))}>
       <option value="">{t("Branch-wide")}</option>{meta.pops.filter(p=>String(p.branch_id)===form.branch_id).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
   </div>
   <label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{t("HR notes")}<textarea style={input} rows={2} maxLength={1000} value={form.remarks}
      onChange={e=>setForm(x=>({...x,remarks:e.target.value}))}/></label>
   <div><button disabled={busy||!form.name||!form.department||!form.branch_id} style={{...button,opacity:busy?0.6:1}}>{busy?t("Saving…"):t("Save Inactive Employee Profile")}</button></div>
  </form>:null}
 </section>;
}
