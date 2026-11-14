import {useEffect,useMemo,useState} from "react";
type Permission={permission_id:number;permission_key:string;module:string;action:string;description:string|null;role_granted:number;override_allowed:number|null;effective:boolean};
type Role={role_key:string;role_name:string};
type Permissions={success:boolean;permissions:Permission[];roles:Role[];available_roles:Role[];canManage:boolean;error?:string};
type Account={id:number;name:string;email:string;role:string;is_active:number;login_id:string|null;login_enabled:number;password_created_at:string|null;has_password:number};
type AccountResponse={success:boolean;staff:Account;canManage:boolean;canResetPassword:boolean;error?:string};
type LoginEvent={id:number;event_type:string;ip_address:string|null;user_agent:string|null;latitude:number|null;longitude:number|null;location_accuracy:number|null;created_at:string};
type AuditEvent={id:number;action:string;module:string;entity_type:string;entity_id:string;created_at:string;actor_name:string|null};
type GeoEvent={id:number;source:string;verdict:string;decision:string|null;latitude:number;longitude:number;accuracy_m:number;ip_address:string;created_at:string};
type Activity={success:boolean;login_events:LoginEvent[];activity:AuditEvent[];geo_events?:GeoEvent[];truncated?:boolean;error?:string};
const bdTime=(v:string)=>v?new Date(v.replace(" ","T")+"Z").toLocaleString("en-GB",{timeZone:"Asia/Dhaka",hour12:false}):"—";
const panel:React.CSSProperties={background:"#fff",border:"1px solid #d8e4ec",padding:15,borderRadius:12,display:"grid",gap:12,minWidth:0};
const btn:React.CSSProperties={background:"#15415f",color:"#fff",border:0,borderRadius:8,padding:"9px 12px",fontWeight:750,fontSize:13,cursor:"pointer"};
const input:React.CSSProperties={padding:"10px 11px",fontSize:13,border:"1px solid #cbd8e5",borderRadius:8,background:"#fff",width:"100%",minWidth:0,boxSizing:"border-box"};
async function getJson<T>(url:string,options?:RequestInit):Promise<T>{
 const r=await fetch(url,{credentials:"same-origin",cache:"no-store",...options});
 const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||"Request failed");
 return j as T;
}
const action=(url:string,body:Record<string,unknown>)=>getJson<{success:boolean;message:string;one_time_password?:string}>(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
const modeValue=(p:Permission)=>p.override_allowed===null?"inherit":p.override_allowed===1?"allow":"deny";
const pill=(color:string)=>({fontSize:11,fontWeight:750,padding:"4px 8px",borderRadius:99,background:color==="green"?"#e0f9ea":color==="red"?"#ffe5e5":"#e9f2fa",color:color==="green"?"#08633d":color==="red"?"#a52626":"#33546e"} as React.CSSProperties);
export default function StaffEmployeeSecurityPanel({staffId,staffName}:{staffId:number;staffName?:string}){
 const [tab,setTab]=useState<"permissions"|"account"|"activity">("permissions");
 const [perms,setPerms]=useState<Permissions|null>(null),[account,setAccount]=useState<Account|null>(null),[activity,setActivity]=useState<Activity|null>(null);
 const [accountCanResetPassword,setAccountCanResetPassword]=useState(false);
 const [search,setSearch]=useState(""),[role,setRole]=useState(""),[loginId,setLoginId]=useState("");
 const [notice,setNotice]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[secret,setSecret]=useState<string|null>(null);
 const [from,setFrom]=useState(""),[to,setTo]=useState("");
 async function load(){
  const query="?staff_id="+staffId;
  try{
   const [p,a]=await Promise.all([getJson<Permissions>("/api/hrm/staff-permissions"+query),getJson<AccountResponse>("/api/hrm/staff-account"+query)]);
   setPerms(p);setAccount(a.staff);setAccountCanResetPassword(a.canResetPassword===true);setLoginId(a.staff.login_id||"");setError("");
  }catch(e){setError(e instanceof Error?e.message:"Unable to load employee account");}
 }
 async function loadActivity(){
  try{const q=new URLSearchParams({staff_id:String(staffId),from,to});const r=await getJson<Activity>("/api/hrm/staff-activity?"+q);setActivity(r);setError("");}
  catch(e){setError(e instanceof Error?e.message:"Unable to load employee activity");}
 }
 useEffect(()=>{setPerms(null);setAccount(null);setActivity(null);setSecret(null);setError("");setNotice("");void load();},[staffId]);
 useEffect(()=>{if(tab==="activity")void loadActivity();},[tab,staffId]);
 const grouped=useMemo(()=>{
  const result=new Map<string,Permission[]>();
  for(const p of perms?.permissions||[]){if(!(p.permission_key+" "+p.description+" "+p.module+" "+p.action).toLowerCase().includes(search.toLowerCase()))continue;
   if(!result.has(p.module))result.set(p.module,[]);result.get(p.module)!.push(p);}
  return [...result.entries()];
 },[perms,search]);
 async function perform(url:string,payload:Record<string,unknown>){
  setBusy(true);setNotice("");setError("");setSecret(null);
  try{const j=await action(url,{staff_id:staffId,...payload});
   if(j.one_time_password)setSecret(j.one_time_password);
   setNotice(j.message||"Employee security updated");
   await load();
   if(tab==="activity")await loadActivity();
  }catch(e){setError(e instanceof Error?e.message:"Could not update employee security");}
  finally{setBusy(false);}
 }
 return <section style={panel}>
  <style>{`@media(max-width:700px){.hrm-employee-permissions-tabs{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))}.hrm-employee-permissions-tabs button{font-size:11px!important;padding:9px 5px!important}.hrm-permission-item{display:grid!important;grid-template-columns:1fr!important}.hrm-permission-item select{width:100%!important}.hrm-employee-account-actions{display:grid!important;grid-template-columns:1fr}.hrm-employee-account-actions button{width:100%}}`}</style>
  <header><h2 style={{fontSize:18,margin:"0 0 4px"}}>Employee Access &amp; Security · {staffName||account?.name||"Staff"}</h2>
   <p style={{fontSize:12,color:"#607487",margin:0}}>Manage <strong>all JupiterBD ERP permissions</strong> per employee, with separate Login ID, Password, Account Status and Activity audit. Role templates for other staff are unchanged.</p></header>
  {error?<p role="alert" style={{padding:10,borderRadius:8,background:"#fff1f1",color:"#a32727",fontSize:12,margin:0}}>{error}</p>:null}
  {notice?<p role="status" style={{padding:10,borderRadius:8,background:"#ecfdf5",color:"#087443",fontSize:12,margin:0}}>{notice}</p>:null}
  <div className="hrm-employee-permissions-tabs" style={{display:"flex",gap:8,flexWrap:"wrap"}}>
   {([["permissions","ERP Permissions"],["account","Login & Password"],["activity","Activity Logs"]] as const).map(([key,label])=>
    <button key={key} type="button" onClick={()=>setTab(key)} style={{...btn,background:tab===key?"#163e5c":"#e9f2f9",color:tab===key?"#fff":"#22536e"}}>{label}</button>)}
  </div>
  {tab==="permissions"?<>
   {perms?.roles?.length?<div style={{fontSize:12,color:"#526a7a"}}>Current role(s): <strong>{perms.roles.map(r=>r.role_name).join(", ")}</strong></div>:<div style={{fontSize:12,color:"#526a7a"}}>Current role(s): <strong>No assigned role</strong></div>}
   {perms?.canManage?<div style={{background:"#f4f8fc",borderRadius:9,padding:10,display:"flex",gap:8,alignItems:"end",flexWrap:"wrap"}}>
    <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,flex:"1 1 160px"}}>Role template
     <select style={input} value={role} onChange={e=>setRole(e.target.value)}><option value="">Select role to assign</option>{perms.available_roles.map(r=><option value={r.role_key} key={r.role_key}>{r.role_name}</option>)}</select>
    </label>
    <button type="button" disabled={!role||busy} style={{...btn,opacity:!role||busy?0.5:1}} onClick={()=>void perform("/api/staff/roles",{staff_id:staffId,role_key:role})}>Assign Role</button>
    <button type="button" disabled={busy} style={{...btn,background:"#6b7280"}} onClick={()=>void perform("/api/hrm/staff-permissions",{operation:"clear_roles"})}>Remove Assigned Roles</button>
   </div>:null}
   <label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>Search all ERP permissions, modules &amp; Dashboard Cards
    <input style={input} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Dashboard cards, Billing, Client, HR, Network, View, Download, Edit…"/></label>
   <p style={{fontSize:12,margin:0,color:"#64748b"}}><strong>Inherit:</strong> follow assigned role. <strong>Allow:</strong> grant individually. <strong>Deny:</strong> block individually. Module presets: No Access, Read, Write, Full. Existing API safety rules and Branch/POP limitations remain enforced.</p>
   {grouped.map(([module,items])=><details key={module} style={{border:"1px solid #dee8f0",borderRadius:9,padding:"11px 12px"}} open={module==="dashboard.cards"||search.trim().length>0?true:undefined}>
    <summary style={{fontSize:14,fontWeight:750,cursor:"pointer",textTransform:"capitalize"}}>{module.replaceAll("."," / ")} · {items.length} permission(s)</summary>
    {perms?.canManage?<div style={{display:"flex",gap:7,alignItems:"center",flexWrap:"wrap",margin:"10px 0",fontSize:12}}>
     <span style={{fontWeight:700}}>Set module level:</span>
     {(["inherit","none","read","write","full"] as const).map(level=>
      <button type="button" key={level} disabled={busy} onClick={()=>void perform("/api/hrm/staff-permissions",{operation:"set_module_level",module,level})}
       style={{...btn,background:level==="full"?"#116d56":level==="none"?"#a13434":"#e8f1f8",color:level==="full"||level==="none"?"#fff":"#19445e",padding:"6px 9px",fontSize:11}}>
       {level[0].toUpperCase()+level.slice(1)}</button>)}
    </div>:null}
    <div style={{display:"grid",gap:4}}>
     {items.map(p=><div className="hrm-permission-item" key={p.permission_key} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:9,borderBottom:"1px solid #eef3f7",padding:"8px 0"}}>
      <div style={{minWidth:0,overflowWrap:"anywhere"}}>
       <strong style={{fontSize:12}}>{p.permission_key}</strong>
       <div style={{fontSize:11,color:"#64748b"}}>{p.description||p.action}</div>
       <span style={pill(p.effective?"green":"red")}>{p.effective?"Effective: Allowed":"Effective: Denied"}</span>
       <span style={{...pill("gray"),marginLeft:6}}>Role: {p.role_granted?"Allow":"None"}</span>
      </div>
      <select disabled={!perms?.canManage||busy} style={{...input,width:125,flexShrink:0}} value={modeValue(p)}
       onChange={e=>void perform("/api/hrm/staff-permissions",{permission_key:p.permission_key,mode:e.target.value})}>
       <option value="inherit">Inherit</option><option value="allow">Allow</option><option value="deny">Deny</option>
      </select>
     </div>)}
    </div>
   </details>)}
   {perms&&!grouped.length?<p style={{fontSize:12,color:"#64748b"}}>No matching permission found.</p>:null}
  </>:null}
  {tab==="account"?<>
   {account?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(135px,1fr))",gap:9}}>
    {([["Employee","Staff #"+account.id],["Email",account.email],["Login ID",account.login_id||"Email only"],["Login",account.login_enabled===1?"Enabled":"Disabled"],["Employment",account.is_active===1?"Active":"Inactive"],["Password",account.has_password===1?"Configured":"Not generated"]] as const).map(([key,value])=><div key={key} style={{padding:10,borderRadius:9,background:"#f1f6fb",minWidth:0,overflowWrap:"anywhere"}}><div style={{fontSize:11,color:"#586e80"}}>{key}</div><strong style={{fontSize:13}}>{value}</strong></div>)}
   </div>:null}
   <p style={{fontSize:12,color:"#64748b",margin:0}}>Login ID is a unique sign-in alias; the internal Staff database ID, attendance, salary and historical records never change. Old email login stays valid. Account login and employment status are separate.</p>
   {account?.role==="admin"&&perms&&account.id===staffId?<div style={{display:"grid",gap:8}}><p style={{fontSize:12,color:"#64748b",margin:0}}>Other administrator account controls and permissions remain protected. Only an explicitly confirmed password reset is available.</p><button type="button" style={{...btn,background:"#7c4a87"}} disabled={busy||!accountCanResetPassword} onClick={()=>{if(!window.confirm("Reset "+account.name+"'s administrator password? Existing sessions will be revoked, and the new password will be displayed only once."))return;void perform("/api/hrm/staff-account",{operation:"reset_password",confirm_admin_reset:true});}}>Regenerate Admin Password (audited)</button>{secret?<div style={{display:"grid",gap:6,padding:12,border:"1px solid #eab308",borderRadius:9}}><strong>One-time Generated Password</strong><code style={{overflowWrap:"anywhere"}}>{secret}</code><button type="button" style={btn} onClick={()=>void navigator.clipboard?.writeText(secret)}>Copy Password</button><button type="button" style={{...btn,background:"#64748b"}} onClick={()=>setSecret(null)}>Hide Password</button></div>:null}</div>:null}
   {account?.role!=="admin"&&account?.role!=="super_admin"?<div style={{display:"grid",gap:11}}>
    <div style={{display:"flex",alignItems:"end",gap:8,flexWrap:"wrap"}}>
     <label style={{display:"grid",gap:5,flex:"1 1 200px",fontSize:12,fontWeight:700}}>Unique Login ID
      <input style={input} placeholder="e.g. employee0030" minLength={4} maxLength={32} value={loginId} onChange={e=>setLoginId(e.target.value)}/></label>
     <button type="button" disabled={busy||loginId.trim().length<4} style={btn} onClick={()=>void perform("/api/hrm/staff-account",{operation:"set_login_id",login_id:loginId})}>Save Login ID</button>
     <button type="button" disabled={busy} style={{...btn,background:"#64748b"}} onClick={()=>void perform("/api/hrm/staff-account",{operation:"clear_login_id"})}>Use Email Only</button>
    </div>
    <div className="hrm-employee-account-actions" style={{display:"flex",gap:8,flexWrap:"wrap"}}>
     <button type="button" disabled={busy} style={btn} onClick={()=>void perform("/api/hrm/staff-account",{operation:"reset_password"})}>{account?.has_password?"Regenerate Password":"Generate Password"}</button>
     <button type="button" disabled={busy||account?.login_enabled===1} style={{...btn,background:"#087443"}} onClick={()=>void perform("/api/hrm/staff-account",{operation:"set_login_enabled",enabled:true})}>Enable Login</button>
     <button type="button" disabled={busy||account?.login_enabled===0} style={{...btn,background:"#a32727"}} onClick={()=>void perform("/api/hrm/staff-account",{operation:"set_login_enabled",enabled:false})}>Disable Login</button>
     <button type="button" disabled={busy} style={{...btn,background:"#475569"}} onClick={()=>void perform("/api/hrm/staff-account",{operation:"revoke_sessions"})}>Logout All Sessions</button>
    </div>
    {secret?<div style={{padding:12,border:"1px solid #eab308",background:"#fffaf0",borderRadius:9,display:"grid",gap:8}}>
     <strong style={{fontSize:13}}>One-time Generated Password</strong>
     <code style={{fontSize:15,overflowWrap:"anywhere",userSelect:"all"}}>{secret}</code>
     <p style={{fontSize:11,margin:0}}>Store and deliver the password securely. It is shown only in this result and never saved in audit logs. Closing this panel clears the visible copy.</p>
     <div style={{display:"flex",gap:9,flexWrap:"wrap"}}>
      <button type="button" style={btn} onClick={()=>void navigator.clipboard?.writeText(secret)}>Copy Password</button>
      <button type="button" style={{...btn,background:"#64748b"}} onClick={()=>setSecret(null)}>Hide Password</button>
     </div>
    </div>:null}
   </div>:null}
  </>:null}
  {tab==="activity"?<section style={{display:"grid",gap:12}}>
   <div style={{display:"flex",alignItems:"end",gap:9,flexWrap:"wrap"}}>
    <label style={{fontSize:12,fontWeight:700}}>From (UTC day)<input type="date" style={input} value={from} onChange={e=>setFrom(e.target.value)}/></label>
    <label style={{fontSize:12,fontWeight:700}}>To (UTC day)<input type="date" style={input} value={to} onChange={e=>setTo(e.target.value)}/></label>
    <button type="button" disabled={busy} style={btn} onClick={()=>void loadActivity()}>Search History</button>
    {from&&to?<a style={{...btn,textDecoration:"none",background:"#136d74",display:"inline-block"}} href={"/api/hrm/staff-activity?"+new URLSearchParams({staff_id:String(staffId),from,to,format:"csv"})}>Export CSV</a>:null}
   </div>
   <p style={{fontSize:12,margin:0,color:"#64748b"}}>Date filters use UTC calendar days. Displayed times use Bangladesh time. Export is permission-controlled and limited to a 31-day interval; narrow the range for large reports.</p>
   {activity?.truncated?<p style={{fontSize:12,color:"#a16207",margin:0}}>History is longer than the displayed result. Use a shorter date range to view earlier records.</p>:null}
   <h3 style={{fontSize:15,margin:0}}>Login History / Device / GPS</h3>
   <div style={{maxWidth:"100%",overflowX:"auto"}}>
    <table style={{minWidth:780,width:"100%",borderCollapse:"collapse",fontSize:12}}>
     <thead><tr style={{textAlign:"left",background:"#eff5fa"}}>{["Date","Event","IP","Browser / Device","Login GPS"].map(n=><th key={n} style={{padding:9}}>{n}</th>)}</tr></thead>
     <tbody>{(activity?.login_events||[]).map(e=><tr key={e.id} style={{borderBottom:"1px solid #edf2f7"}}>
      <td style={{padding:9}}>{bdTime(e.created_at)}</td><td style={{padding:9}}>{e.event_type}</td><td style={{padding:9}}>{e.ip_address||"—"}</td>
      <td style={{padding:9,maxWidth:200,overflowWrap:"anywhere"}}>{e.user_agent||"—"}</td>
      <td style={{padding:9}}>{e.latitude!==null&&e.longitude!==null?<a href={"https://www.google.com/maps?q="+encodeURIComponent(e.latitude+","+e.longitude)} target="_blank" rel="noreferrer">View Map</a>:"—"}</td>
     </tr>)}</tbody>
    </table>
   </div>
   <h3 style={{fontSize:15,margin:0}}>ERP GPS / Location Timeline</h3>
   <div style={{maxWidth:"100%",overflowX:"auto"}}>
    <table style={{minWidth:780,width:"100%",borderCollapse:"collapse",fontSize:12}}>
     <thead><tr style={{textAlign:"left",background:"#eff5fa"}}>{["Bangladesh Time","Source","Zone result","Decision","Accuracy","Location"].map(n=><th key={n} style={{padding:9}}>{n}</th>)}</tr></thead>
     <tbody>{(activity?.geo_events||[]).map(e=><tr key={e.source+"-"+e.id} style={{borderBottom:"1px solid #edf2f7"}}>
      <td style={{padding:9}}>{bdTime(e.created_at)}</td><td style={{padding:9}}>{e.source}</td>
      <td style={{padding:9}}>{e.verdict}</td><td style={{padding:9}}>{e.decision||"—"}</td>
      <td style={{padding:9}}>{Math.round(e.accuracy_m)} m</td>
      <td style={{padding:9}}><a href={"https://www.google.com/maps?q="+encodeURIComponent(e.latitude+","+e.longitude)} target="_blank" rel="noreferrer">View Map</a></td>
     </tr>)}</tbody>
    </table>
   </div>
   <h3 style={{fontSize:15,margin:0}}>ERP Activity &amp; Permission Audit</h3>
   <div style={{maxWidth:"100%",overflowX:"auto"}}>
    <table style={{minWidth:700,width:"100%",borderCollapse:"collapse",fontSize:12}}>
     <thead><tr style={{textAlign:"left",background:"#eff5fa"}}>{["Date","Action","Module","Actor","Reference"].map(n=><th key={n} style={{padding:9}}>{n}</th>)}</tr></thead>
     <tbody>{(activity?.activity||[]).map(e=><tr key={e.id} style={{borderBottom:"1px solid #edf2f7"}}>
      <td style={{padding:9}} >{bdTime(e.created_at)}</td><td style={{padding:9}}>{e.action}</td><td style={{padding:9}}>{e.module}</td>
      <td style={{padding:9}}>{e.actor_name||"System"}</td><td style={{padding:9}}>{e.entity_type} #{e.entity_id}</td>
     </tr>)}</tbody>
    </table>
   </div>
   {activity&&!activity.login_events.length&&!activity.activity.length&&!(activity.geo_events||[]).length?<p style={{fontSize:12,color:"#64748b"}}>No recorded login or ERP actions for this employee.</p>:null}
  </section>:null}
 </section>;
}
