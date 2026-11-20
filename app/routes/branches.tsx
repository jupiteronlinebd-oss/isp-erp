import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

function denied(){return new Response("Branch management permission required",{status:403});}
async function requireManager(env:AuthEnv,request:Request){
 const session=await getStaffSession(env,request);
 if(!session||(!hasPermission(session,"branches.manage")&&session.role!=="admin"&&session.role!=="super_admin")) throw denied();
 return session;
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv; await requireManager(env,request);
 const [branches,pops,staff,scopes]=await Promise.all([
  env.DB.prepare("SELECT b.*,COUNT(p.id) AS pop_count FROM branches b LEFT JOIN pops p ON p.branch_id=b.id GROUP BY b.id ORDER BY b.name").all(),
  env.DB.prepare("SELECT p.id,p.pop_code,p.name,p.status,p.branch_id,b.name AS branch_name FROM pops p LEFT JOIN branches b ON b.id=p.branch_id ORDER BY p.name").all(),
  env.DB.prepare("SELECT id,name,email,role,is_active FROM staff WHERE is_active=1 ORDER BY name").all(),
  env.DB.prepare("SELECT sbs.id,sbs.staff_id,s.name AS staff_name,sbs.branch_id,b.name AS branch_name,sbs.pop_id,p.name AS pop_name FROM staff_branch_scopes sbs JOIN staff s ON s.id=sbs.staff_id JOIN branches b ON b.id=sbs.branch_id LEFT JOIN pops p ON p.id=sbs.pop_id ORDER BY s.name,b.name,p.name").all()
 ]);
 return {branches:branches.results,pops:pops.results,staff:staff.results,scopes:scopes.results};
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;let actor;
 try{actor=await requireManager(env,request);}catch{return Response.json({error:"Branch management permission required"},{status:403});}
 if(!isSameOrigin(request))return Response.json({error:"Invalid request origin"},{status:403});
 const f=await request.formData(),intent=String(f.get("intent")||"");
 const n=(k:string)=>Number(f.get(k)||0),s=(k:string,max=250)=>String(f.get(k)||"").trim().slice(0,max);
 const audit=(action:string,type:string,id:string,after:unknown)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,action,"branches",type,id,JSON.stringify(after));
 try{
  if(intent==="branch"){
   const code=s("branch_code",30).toUpperCase(),name=s("name",120),address=s("address",300),contact=s("contact_person",120),phone=s("phone",30),status=s("status",20);
   if(!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(code)||!name||!["active","inactive"].includes(status))return Response.json({error:"Enter a valid unique branch code, name and status."},{status:400});
   // Branch creation and its audit record must commit atomically.
   await env.DB.batch([
    env.DB.prepare("INSERT INTO branches(branch_code,name,address,contact_person,phone,status,created_by) VALUES(?,?,?,?,?,?,?)").bind(code,name,address||null,contact||null,phone||null,status,actor.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'branch.create','branches','branch',CAST(last_insert_rowid() AS TEXT),?)").bind(actor.staffId,JSON.stringify({branch_code:code,name,status}))
   ]);
  }else if(intent==="pop-create"){
   const code=s("pop_code",30).toUpperCase(),name=s("name",120),address=s("address",300),status=s("status",20),branch=n("branch_id")||null;
   if(!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(code)||!name||!["active","inactive","maintenance"].includes(status))return Response.json({error:"Enter a valid POP code, name and status."},{status:400});
   if(branch&&!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active branch."},{status:400});
   // Both statements run in one D1 transaction; the audit resolves the inserted ID
   // from the same SQLite connection using last_insert_rowid().
   await env.DB.batch([
    env.DB.prepare("INSERT INTO pops(pop_code,name,address,status,branch_id) VALUES(?,?,?,?,?)").bind(code,name,address||null,status,branch),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'pop.create','branches','pop',CAST(last_insert_rowid() AS TEXT),?)").bind(actor.staffId,JSON.stringify({pop_code:code,name,status,branch_id:branch}))
   ]);
  }else if(intent==="branch-status"){
   const id=n("branch_id"),status=s("status",20);
   if(!id||!["active","inactive"].includes(status))return Response.json({error:"Invalid branch status."},{status:400});
   // Validate the target before batching; the UPDATE and audit must commit together.
   if(!await env.DB.prepare("SELECT id FROM branches WHERE id=?").bind(id).first())
    return Response.json({error:"Branch not found."},{status:404});
   const results=await env.DB.batch([
    env.DB.prepare("UPDATE branches SET status=?,updated_at=datetime('now') WHERE id=?").bind(status,id),
    audit("branch.status.update","branch",String(id),{status})
   ]);
   if(!results[0]?.meta?.changes)return Response.json({error:"Branch status was not changed."},{status:409});
  }else if(intent==="pop-assign"){
   const pop=n("pop_id"),branch=n("branch_id");
   if(!pop||!branch||!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active branch and POP."},{status:400});
   const p=await env.DB.prepare("SELECT id,pop_code,branch_id FROM pops WHERE id=?").bind(pop).first<any>();
   if(!p)return Response.json({error:"POP not found."},{status:404});
   await env.DB.batch([env.DB.prepare("UPDATE pops SET branch_id=?,updated_at=datetime('now') WHERE id=?").bind(branch,pop),audit("pop.branch.assign","pop",String(pop),{branch_id:branch,previous_branch_id:p.branch_id})]);
  }else if(intent==="staff-scope"){
   const staff=n("staff_id"),branch=n("branch_id"),pop=n("pop_id")||null;
   if(!staff||!branch||!await env.DB.prepare("SELECT id FROM staff WHERE id=? AND is_active=1").bind(staff).first()||!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active staff member and branch."},{status:400});
   if(pop&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=?").bind(pop,branch).first())return Response.json({error:"Selected POP does not belong to this branch."},{status:400});
   const result=await env.DB.prepare("INSERT OR IGNORE INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(?,?,?,?)").bind(staff,branch,pop,actor.staffId).run();
   if(result.meta?.changes)await audit("staff.branch.scope.assign","staff_scope",String(result.meta?.last_row_id||""),{staff_id:staff,branch_id:branch,pop_id:pop}).run();
  }else if(intent==="scope-remove"){
   const id=n("scope_id");if(!id)return Response.json({error:"Invalid scope."},{status:400});
   const scope=await env.DB.prepare("SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes WHERE id=?").bind(id).first<any>();
   if(!scope)return Response.json({error:"Scope not found."},{status:404});
   await env.DB.batch([env.DB.prepare("DELETE FROM staff_branch_scopes WHERE id=?").bind(id),audit("staff.branch.scope.remove","staff_scope",String(id),scope)]);
  }else return Response.json({error:"Unknown action."},{status:400});
  return Response.redirect(new URL("/branches",request.url),303);
 }catch(e){return Response.json({error:"Could not save. Check unique codes, assigned POP ownership and database migration status."},{status:409});}
}
const input:React.CSSProperties={width:"100%",minWidth:0,padding:10,border:"1px solid #cbd5e1",borderRadius:8,background:"#fff"};
const btn:React.CSSProperties={padding:"10px 14px",border:0,borderRadius:8,background:"#941b81",color:"#fff",fontWeight:700,cursor:"pointer"};
const td:React.CSSProperties={padding:10,borderBottom:"1px solid #e5eaf1",fontSize:12,verticalAlign:"top"};
const th:React.CSSProperties={...td,background:"#f1f5f9",fontWeight:700};
export default function BranchesPage(){
  const { t } = useUiLanguage();
 const {branches,pops,staff,scopes}=useLoaderData<typeof loader>();
 const actionData=useActionData<typeof action>();
 const active=(branches as any[]).filter(b=>b.status==="active");
 return <main style={{maxWidth:1200,color:"#1e293b"}}>
 <header style={{marginBottom:18}}><div style={{fontSize:12,color:"#64748b"}}>{t("JupiterBD ERP / Organization")}</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("Branch & POP Management")}</h1><p style={{color:"#64748b"}}>{t("Head Office → Branch → POP. This accounting ownership structure is separate from Zone → Sub Zone → Box geography.")}</p></header>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10,marginBottom:16}}>{[["Branches",branches.length],["Active Branches",active.length],["Assigned POPs",(pops as any[]).filter(p=>p.branch_id).length],["Unassigned POPs",(pops as any[]).filter(p=>!p.branch_id).length],["Staff Scopes",scopes.length]].map(([label,value])=><div key={String(label)} style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14}}><div style={{fontSize:12,color:"#64748b"}}>{t(String(label))}</div><strong style={{fontSize:23}}>{value}</strong></div>)}</div>
 {actionData&&"error" in actionData&&actionData.error&&<p role="alert" style={{padding:12,background:"#fef2f2",color:"#991b1b",borderRadius:8}}>{actionData.error}</p>}
 <section style={panel}><h2 style={h2}>{t("Create Branch")}</h2><Form method="post" style={form}><input type="hidden" name="intent" value="branch"/><input name="branch_code" required maxLength={30} placeholder={t("Branch code (e.g. DHAKA-01)")} style={input}/><input name="name" required maxLength={120} placeholder={t("Branch name")} style={input}/><input name="address" maxLength={300} placeholder={t("Address")} style={input}/><input name="contact_person" maxLength={120} placeholder={t("Contact person")} style={input}/><input name="phone" maxLength={30} placeholder={t("Phone")} style={input}/><select name="status" style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select><button style={btn}>{t("Create Branch")}</button></Form></section>
 <section style={panel}><h2 style={h2}>{t("Branch List")}</h2><div style={scroll}><table style={table}><thead><tr>{["Code","Branch","Address","Contact","Phone","POP Count","Status","Action"].map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>{(branches as any[]).map(b=><tr key={b.id}><td style={td}>{b.branch_code}</td><td style={td}>{b.name}</td><td style={td}>{b.address||"—"}</td><td style={td}>{b.contact_person||"—"}</td><td style={td}>{b.phone||"—"}</td><td style={td}>{b.pop_count}</td><td style={td}>{b.status}</td><td style={td}><Form method="post" style={{display:"flex",gap:6}}><input type="hidden" name="intent" value="branch-status"/><input type="hidden" name="branch_id" value={b.id}/><select name="status" defaultValue={b.status} style={{...input,width:110}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select><button style={btn}>{t("Save")}</button></Form></td></tr>)}{!branches.length&&<tr><td style={td} colSpan={8}>{t("No branches created yet.")}</td></tr>}</tbody></table></div></section>
 <section style={panel}><h2 style={h2}>{t("Create POP")}</h2><Form method="post" style={form}><input type="hidden" name="intent" value="pop-create"/><input name="pop_code" required maxLength={30} placeholder={t("POP code (e.g. DHAKA-POP-01)")} style={input}/><input name="name" required maxLength={120} placeholder={t("POP name")} style={input}/><input name="address" maxLength={300} placeholder={t("Address")} style={input}/><select name="branch_id" style={input}><option value="">{t("Unassigned")}</option>{active.map(b=><option key={b.id} value={b.id}>{b.branch_code} — {b.name}</option>)}</select><select name="status" style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="maintenance">{t("Maintenance")}</option></select><button style={btn}>{t("Create POP")}</button></Form></section>
 <section style={panel}><h2 style={h2}>{t("Assign POP to Branch")}</h2><p style={hint}>{t("Each POP belongs to one Branch. Existing POPs remain unassigned; no assignment was inferred.")}</p><Form method="post" style={form}><input type="hidden" name="intent" value="pop-assign"/><select name="pop_id" required style={input}><option value="">{t("Select POP")}</option>{(pops as any[]).map(p=><option key={p.id} value={p.id}>{p.pop_code} — {p.name} {p.branch_name?"(Current: "+p.branch_name+")":"(Unassigned)"}</option>)}</select><select name="branch_id" required style={input}><option value="">{t("Select Branch")}</option>{active.map(b=><option key={b.id} value={b.id}>{b.branch_code} — {b.name}</option>)}</select><button style={btn}>{t("Assign POP")}</button></Form><div style={scroll}><table style={table}><thead><tr><th style={th}>{t("POP")}</th><th style={th}>{t("Current Branch")}</th><th style={th}>{t("Status")}</th></tr></thead><tbody>{(pops as any[]).map(p=><tr key={p.id}><td style={td}>{p.pop_code} — {p.name}</td><td style={td}>{p.branch_name||"Unassigned"}</td><td style={td}>{p.status}</td></tr>)}</tbody></table></div></section>
 <section style={panel}><h2 style={h2}>{t("Assign Staff Branch / POP Scope")}</h2><p style={hint}>{t("This records each staff member's Branch/POP scope. Row-level enforcement in the existing customer, billing, and finance APIs will be added in a later step; this change does not enforce scope across every module by itself.")}</p><Form method="post" style={form}><input type="hidden" name="intent" value="staff-scope"/><select name="staff_id" required style={input}><option value="">{t("Select Staff")}</option>{(staff as any[]).map(s=><option key={s.id} value={s.id}>{s.name} — {s.email}</option>)}</select><select name="branch_id" required style={input}><option value="">{t("Select Branch")}</option>{active.map(b=><option key={b.id} value={b.id}>{b.branch_code} — {b.name}</option>)}</select><select name="pop_id" style={input}><option value="">{t("Whole Branch")}</option>{(pops as any[]).filter(p=>p.branch_id).map(p=><option key={p.id} value={p.id}>{p.pop_code} — {p.name} (Branch {p.branch_name})</option>)}</select><button style={btn}>{t("Assign Staff Scope")}</button></Form><div style={scroll}><table style={table}><thead><tr>{["Staff","Branch","POP Scope","Action"].map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>{(scopes as any[]).map(s=><tr key={s.id}><td style={td}>{s.staff_name}</td><td style={td}>{s.branch_name}</td><td style={td}>{s.pop_name||"All POPs in branch"}</td><td style={td}><Form method="post"><input type="hidden" name="intent" value="scope-remove"/><input type="hidden" name="scope_id" value={s.id}/><button style={{...btn,background:"#b91c1c"}}>{t("Remove")}</button></Form></td></tr>)}{!scopes.length&&<tr><td style={td} colSpan={4}>{t("No staff scopes assigned.")}</td></tr>}</tbody></table></div></section>
 </main>;
}
const panel:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,marginBottom:16};
const h2:React.CSSProperties={fontSize:16,margin:"0 0 12px"};
const form:React.CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:9,marginBottom:14};
const scroll:React.CSSProperties={overflowX:"auto",marginTop:12};
const table:React.CSSProperties={width:"100%",borderCollapse:"collapse",minWidth:700};
const hint:React.CSSProperties={fontSize:12,color:"#9a5b12",margin:"0 0 12px"};
