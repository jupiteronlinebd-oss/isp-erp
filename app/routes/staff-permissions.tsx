import { useUiLanguage } from "../lib/use-ui-language";
import { useState } from "react";
import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || (session.role!=="admin" && session.role!=="super_admin")) throw new Response("Administrator permission required",{status:403});
  const [roles,staff,permissions]=await Promise.all([
    env.DB.prepare("SELECT id,role_key,role_name,description FROM roles WHERE role_key NOT IN ('admin','super_admin') ORDER BY role_name").all(),
    env.DB.prepare("SELECT s.id,s.name,s.email,s.role,s.is_active,GROUP_CONCAT(r.role_key) AS assigned_roles FROM staff s LEFT JOIN staff_role_assignments a ON a.staff_id=s.id LEFT JOIN roles r ON r.id=a.role_id GROUP BY s.id ORDER BY s.name").all(),
    env.DB.prepare("SELECT p.permission_key,p.module,p.action,p.description,r.role_key,COALESCE(rp.allowed,0) AS allowed FROM permissions p CROSS JOIN roles r LEFT JOIN role_permissions rp ON rp.permission_id=p.id AND rp.role_id=r.id WHERE r.role_key NOT IN ('admin','super_admin') ORDER BY r.role_name,p.module,p.action").all()
  ]);
  return {roles:roles.results,staff:staff.results,permissions:permissions.results};
}

type AccessLevel="none"|"read"|"write"|"full";
function permissionForLevel(action:string,level:AccessLevel) {
  if(level==="none") return false;
  if(level==="full") return true;
  const name=action.toLowerCase();
  const read=/(view|read|list|search|history|report|export|dashboard|status)/.test(name);
  if(level==="read") return read;
  return read || /(create|add|update|edit|upload|record|collect|receive|issue|reply|respond|resolve|close)/.test(name);
}

export default function StaffPermissionsPage() {
    const { t } = useUiLanguage();
const {roles,staff,permissions}=useLoaderData<typeof loader>();
  const [staffId,setStaffId]=useState("");
  const [staffRole,setStaffRole]=useState("billing_staff");
  const [roleKey,setRoleKey]=useState("billing_staff");
  const [activeTab,setActiveTab]=useState<"users"|"roles">("users");
  const [saving,setSaving]=useState("");
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [overrides,setOverrides]=useState<Record<string,boolean>>({});
  const [levels,setLevels]=useState<Record<string,AccessLevel|"custom">>({});
  const selected=(permissions as any[]).filter(p=>p.role_key===roleKey);
  async function savePermission(permissionKey:string,allowed:boolean) {
    const response=await fetch("/api/roles/permissions",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({role_key:roleKey,permission_key:permissionKey,allowed})});
    const result=await response.json() as {success?:boolean;error?:string;message?:string};
    if(!response.ok||!result.success) throw new Error(result.error||"Could not save permission");
  }
  async function post(url:string,payload:Record<string,unknown>) {
    setSaving(url);setNotice("");setError("");
    try {
      const response=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const result=await response.json() as {success?:boolean;error?:string;message?:string};
      if(!response.ok||!result.success) throw new Error(result.error||"Could not save changes");
      setNotice(result.message||"Saved successfully");
      if(url==="/api/staff/roles") window.location.reload();
    } catch(e) {setError(e instanceof Error?e.message:"Could not save changes");}
    finally {setSaving("");}
  }
  async function applyLevel(module:string,level:AccessLevel) {
    const items=selected.filter(p=>p.module===module);
    setSaving("level:"+module);setNotice("");setError("");
    try {
      for(const p of items) await savePermission(p.permission_key,permissionForLevel(p.action,level));
      setOverrides(o=>{const next={...o};for(const p of items)next[p.permission_key]=permissionForLevel(p.action,level);return next;});
      setNotice(module+" module access set to "+level.toUpperCase()+".");
    } catch(e) {setError(e instanceof Error?e.message:"Could not apply access level");}
    finally {setSaving("");}
  }
  const groups=new Map<string,any[]>();
  for(const p of selected){if(!groups.has(p.module))groups.set(p.module,[]);groups.get(p.module)!.push(p);}
  return <main style={{maxWidth:1150,margin:"0 auto",color:"#1e293b"}}>
    <header style={{marginBottom:20}}><div style={{fontSize:12,color:"#64748b"}}>JupiterBD ERP / Security</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("Staff Roles & Permissions")}</h1><p style={{color:"#64748b",margin:0}}>Control staff access by role and module with Read, Write and Full access levels.</p></header>
    {notice&&<p role="status" style={{padding:12,background:"#ecfdf5",color:"#047857",borderRadius:8}}>{notice}</p>}
    {error&&<p role="alert" style={{padding:12,background:"#fef2f2",color:"#b91c1c",borderRadius:8}}>{error}</p>}
    <nav aria-label={t("User management sections")} style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:14}}>
      <button type="button" aria-pressed={activeTab==="users"} onClick={()=>setActiveTab("users")} style={{...tabStyle,background:activeTab==="users"?"#1d4ed8":"#eff6ff",color:activeTab==="users"?"#fff":"#1e40af"}}>{t("Application Users")}</button>
      <button type="button" aria-pressed={activeTab==="roles"} onClick={()=>setActiveTab("roles")} style={{...tabStyle,background:activeTab==="roles"?"#1d4ed8":"#eff6ff",color:activeTab==="roles"?"#fff":"#1e40af"}}>{t("User Roles & Permissions")}</button>
    </nav>
    {activeTab==="users"&&<div style={{fontSize:12,color:"#475569",marginBottom:10}}>{t("Staff accounts and role assignments · passwords are never displayed")}</div>}
    {activeTab==="users"&&    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:16}}>
      <h2 style={{fontSize:17,marginTop:0}}>{t("Assign staff role")}</h2>
      <p style={{fontSize:12,color:"#64748b"}}>A staff member receives the permissions attached to the selected role. Built-in administrator access is protected.</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:10}}>
        <label style={{display:"grid",gap:6,fontSize:12}}>{t("Staff member")}<select value={staffId} onChange={e=>setStaffId(e.target.value)} style={control}><option value="">{t("Select staff")}</option>{(staff as any[]).map(s=><option key={s.id} value={s.id}>{s.name} · {s.email} {s.is_active? "":"(inactive)"}</option>)}</select></label>
        <label style={{display:"grid",gap:6,fontSize:12}}>{t("Role")}<select value={staffRole} onChange={e=>setStaffRole(e.target.value)} style={control}>{(roles as any[]).map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select></label>
        <button disabled={!staffId||!!saving} onClick={()=>post("/api/staff/roles",{staff_id:Number(staffId),role_key:staffRole})} style={primary}>{saving==="/api/staff/roles"?"Saving…":"Assign Role"}</button>
      </div>
      <div style={{overflowX:"auto",marginTop:15}}><table style={table}><thead><tr><th style={th}>{t("Staff")}</th><th style={th}>{t("Current Role")}</th><th style={th}>{t("Status")}</th></tr></thead><tbody>{(staff as any[]).map(s=><tr key={s.id}><td style={td}>{s.name}<div style={{fontSize:11,color:"#64748b"}}>{s.email}</div></td><td style={td}>{s.role==="admin"?"Admin":s.role==="super_admin"?"Super Admin":s.assigned_roles||"Not assigned"}</td><td style={td}>{s.is_active?"Active":"Inactive"}</td></tr>)}</tbody></table></div>
    </section>
    }
    {activeTab==="roles"&&    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:17,marginTop:0}}>{t("Role permission matrix")}</h2>
      <label style={{display:"grid",gap:6,maxWidth:320,fontSize:12}}>{t("Choose role")}<select value={roleKey} onChange={e=>{setRoleKey(e.target.value);setOverrides({});setLevels({});}} style={control}>{(roles as any[]).map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select></label>
      <div style={{display:"flex",flexWrap:"wrap",gap:12,margin:"14px 0",fontSize:12,color:"#475569"}}><span><b>Read:</b> View records only</span><span><b>Write:</b> Read + Create + Update</span><span><b>Full:</b> All module actions, including delete/approval</span></div>
      <p style={{fontSize:12,color:"#64748b"}}>Choose an access level for each module and press Apply. You can still customize individual permissions below. Full access should be limited to trusted roles.</p>
      {[...groups.entries()].map(([module,items])=><div key={module} style={{marginTop:16,border:"1px solid #e2e8f0",borderRadius:9,padding:"12px 14px"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
          <h3 style={{fontSize:14,textTransform:"capitalize",margin:0}}>{module}</h3>
          <div style={{display:"flex",gap:7,alignItems:"center",flexWrap:"wrap"}}>
            <select aria-label={module+" access level"} value={levels[module]||"custom"} onChange={e=>setLevels(o=>({...o,[module]:e.target.value as AccessLevel|"custom"}))} style={{...control,width:"auto",minWidth:112,padding:7}}>
              <option value="custom">{t("Custom")}</option><option value="none">{t("No Access")}</option><option value="read">{t("Read")}</option><option value="write">{t("Write")}</option><option value="full">{t("Full")}</option>
            </select>
            <button disabled={!levels[module]||levels[module]==="custom"||!!saving} onClick={()=>{const level=levels[module];if(level&&level!=="custom")void applyLevel(module,level);}} style={smallButton}>{saving==="level:"+module?"Applying…":"Apply"}</button>
          </div>
        </div>
        {items.map(p=>{const checked=overrides[p.permission_key]??(Number(p.allowed)===1);return <div key={p.permission_key} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,padding:"9px 0",borderBottom:"1px solid #f1f5f9"}}>
          <div><strong style={{fontSize:13}}>{p.action.replaceAll("_"," ")}</strong><div style={{fontSize:11,color:"#64748b"}}>{p.description||p.permission_key}</div></div>
          <div style={{display:"flex",alignItems:"center",gap:8,flexShrink:0}}><label style={{fontSize:11,display:"flex",gap:5,alignItems:"center"}}><input type="checkbox" checked={checked} onChange={e=>setOverrides(o=>({...o,[p.permission_key]:e.target.checked}))}/> Allow</label><button disabled={saving===p.permission_key||!!saving} onClick={()=>post("/api/roles/permissions",{role_key:roleKey,permission_key:p.permission_key,allowed:checked})} style={smallButton}>{saving===p.permission_key?"…":"Save"}</button></div>
        </div>})}
      </div>)}
    </section>}

    <p style={{fontSize:11,color:"#64748b",marginTop:14}}>Security note: permission changes are recorded in the audit log. Staff should sign in again to refresh their session permissions.</p>
  </main>;
}
const control:React.CSSProperties={width:"100%",padding:10,border:"1px solid #cbd5e1",borderRadius:8,background:"#fff"};
const primary:React.CSSProperties={alignSelf:"end",padding:"11px 16px",background:"#941b81",color:"#fff",border:0,borderRadius:8,fontWeight:700,cursor:"pointer"};
const smallButton:React.CSSProperties={padding:"7px 11px",border:"1px solid #cbd5e1",background:"#f8fafc",borderRadius:6,cursor:"pointer"};
const table:React.CSSProperties={width:"100%",borderCollapse:"collapse",fontSize:12};
const th:React.CSSProperties={textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"};
const td:React.CSSProperties={padding:10,borderBottom:"1px solid #f1f5f9"};

const tabStyle={border:"1px solid #bfdbfe",borderRadius:9,padding:"10px 14px",fontSize:13,fontWeight:700,cursor:"pointer"} as const;
