import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useLoaderData } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

// Section permissions are enforced server-side, not merely by hiding navigation.
const popSectionPermissions:Record<string,string> = {
 dashboard:"branches.view", package:"branches.view", "tariff-config":"branches.tariffs.manage",
 add:"branches.manage", list:"branches.view", funding:"branches.funding.manage",
 payments:"branches.payments.register", settlement:"branches.settlements.manage",
 notice:"branches.notices.manage"
};
async function requirePopAccess(env: AuthEnv, request: Request, section: string, write = false) {
 const session = await getStaffSession(env, request);
 if (!session) throw new Response("Authentication required", { status: 401 });
 const required = write && section === "list" ? "branches.manage" : popSectionPermissions[section];
 if (!required) throw new Response("Not found", { status: 404 });
 const allowed = session.role === "admin" || session.role === "super_admin"
  || (["dashboard","package","add","list"].includes(section) && hasPermission(session, "branches.manage")) || hasPermission(session, required);
 if (!allowed) throw new Response("POP section permission required", { status: 403 });
 return session;
}

function isPopAdmin(actor: {role:string;permissions:string[]}):boolean {
 // Branch management permission never grants global POP access.
 return actor.role === "admin" || actor.role === "super_admin";
}
async function scopedPopIds(db:D1Database,staffId:number):Promise<Set<number>> {
 const {results}=await db.prepare("SELECT DISTINCT p.id FROM pops p JOIN staff_branch_scopes s ON s.branch_id=p.branch_id AND (s.pop_id IS NULL OR s.pop_id=p.id) JOIN branches b ON b.id=p.branch_id WHERE s.staff_id=? AND b.status='active'").bind(staffId).all<{id:number}>();
 return new Set(results.map(r=>Number(r.id)));
}


const sections:Record<string,{title:string;description:string}> = {
 dashboard:{title:"POP Dashboard",description:"POP-specific operational overview and assigned staff. Live network status is not inferred from business status."},
 package:{title:"Branch Package",description:"View the ISP service packages available for POP operations."},
 "tariff-config":{title:"Branch Tariff Config",description:"Configure POP-specific recurring charges and effective dates."},
 add:{title:"Add Branch",description:"Register a Point of Presence and its location hierarchy."},
 list:{title:"Branch List",description:"Manage POP locations and operational status."},
 funding:{title:"Branch Funding",description:"Record POP funding and expenses. Entries are an operational register, not bank transactions."},
 payments:{title:"Client PGW Payments",description:"Record and verify gateway payment references; this does not initiate or confirm a gateway charge."},
 settlement:{title:"PGW Transaction Settlement",description:"Record gateway settlement statements and reconciliation status."},
 notice:{title:"Branch Notice",description:"Prepare and publish notices for a selected POP."},
};
const input:React.CSSProperties={padding:10,border:"1px solid #cbd5e1",borderRadius:8,minWidth:0,width:"100%"};
const btn:React.CSSProperties={padding:"10px 15px",border:0,borderRadius:8,background:"#941b81",color:"#fff",fontWeight:700,cursor:"pointer"};
const td:React.CSSProperties={padding:11,borderBottom:"1px solid #e8edf5",textAlign:"left",fontSize:13};
const th:React.CSSProperties={...td,background:"#f8fafc",fontWeight:700,color:"#475569"};

export async function loader({context,params,request}:LoaderFunctionArgs){
 const section=String(params.section||"list");
 const actor=await requirePopAccess(context.cloudflare.env as AuthEnv, request, section);
 if(!sections[section]) throw new Response("Not found",{status:404});
 const db=(context.cloudflare.env as Env).DB;
 const [pops,packages,zones,subzones,boxes]=await Promise.all([
  db.prepare("SELECT p.*,z.name AS zone_name,sz.name AS sub_zone_name,b.name AS box_name FROM pops p LEFT JOIN config_options z ON z.id=p.zone_id LEFT JOIN config_options sz ON sz.id=p.sub_zone_id LEFT JOIN config_options b ON b.id=p.box_id ORDER BY p.name").all(),
  section==="package"?db.prepare("SELECT id,name,speed_mbps,price,duration_days,is_active FROM packages ORDER BY name").all():Promise.resolve({results:[]}),
  db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all()
 ]);
 let rows:any[]=[];
 if(section==="tariff-config") rows=(await db.prepare("SELECT t.*,p.name AS pop_name FROM pop_tariffs t JOIN pops p ON p.id=t.pop_id ORDER BY t.created_at DESC LIMIT 200").all()).results as any[];
 if(section==="funding") rows=(await db.prepare("SELECT f.*,p.name AS pop_name FROM pop_funding f JOIN pops p ON p.id=f.pop_id ORDER BY f.entry_date DESC,f.id DESC LIMIT 200").all()).results as any[];
 if(section==="payments") rows=(await db.prepare("SELECT x.*,p.name AS pop_name,c.name AS customer_name FROM client_pgw_payments x JOIN pops p ON p.id=x.pop_id LEFT JOIN customers c ON c.id=x.customer_id ORDER BY x.payment_date DESC,x.id DESC LIMIT 200").all()).results as any[];
 if(section==="settlement") rows=(await db.prepare("SELECT s.*,p.name AS pop_name FROM pgw_settlements s JOIN pops p ON p.id=s.pop_id ORDER BY s.settlement_date DESC,s.id DESC LIMIT 200").all()).results as any[];
 if(section==="notice") rows=(await db.prepare("SELECT n.*,p.name AS pop_name FROM pop_notices n JOIN pops p ON p.id=n.pop_id ORDER BY n.created_at DESC LIMIT 200").all()).results as any[];
 const allowedIds=isPopAdmin(actor)?null:await scopedPopIds(db,actor.staffId);
 const popParam=new URL(request.url).searchParams.get("pop_id");
 const requestedPop=popParam===null?0:Number(popParam);
 if(popParam!==null&&(!/^[1-9]\d*$/.test(popParam)||!Number.isSafeInteger(requestedPop))) throw new Response("Invalid POP identifier",{status:400});
 if(requestedPop>0&&allowedIds&&!allowedIds.has(requestedPop)) throw new Response("POP is outside assigned scope",{status:403});
 const scopedPops=allowedIds?(pops.results as any[]).filter(p=>allowedIds.has(Number(p.id))):(pops.results as any[]);
 const visiblePops=requestedPop>0?scopedPops.filter(p=>Number(p.id)===requestedPop):scopedPops;
 const visibleRows=rows.filter(r=>(!allowedIds||allowedIds.has(Number(r.pop_id)))&&(!requestedPop||Number(r.pop_id)===requestedPop));
 const dashboardStaff=section==="dashboard"&&visiblePops.length? (await db.prepare("SELECT sbs.pop_id,sbs.branch_id,s.id,s.name,s.role FROM staff_branch_scopes sbs JOIN staff s ON s.id=sbs.staff_id AND s.is_active=1 WHERE sbs.branch_id IN ("+visiblePops.map(()=>"?").join(",")+") ORDER BY s.name LIMIT 500").bind(...visiblePops.map((p:any)=>Number(p.branch_id)||-1)).all()).results as any[]:[];
 const assignedStaff=dashboardStaff.filter(st=>visiblePops.some((pop:any)=>Number(pop.branch_id)===Number(st.branch_id)&&(st.pop_id===null||Number(st.pop_id)===Number(pop.id))));
 return {section,meta:sections[section],pops:visiblePops,packages:packages.results,zones:zones.results,subzones:subzones.results,boxes:boxes.results,rows:visibleRows,assignedStaff,canManage:isPopAdmin(actor)};
}

export async function action({context,params,request}:ActionFunctionArgs){
 if (request.method !== "POST") return Response.json({error:"Method not allowed"},{status:405});
 const section=String(params.section||"");
 const actor = await requirePopAccess(context.cloudflare.env as AuthEnv, request, section, true);
 if (section === "package") return Response.json({error:"Packages are read-only in POP management"},{status:405});
 if (!isSameOrigin(request)) return Response.json({error:"Invalid request origin"},{status:403});
 if(!sections[section])return Response.json({error:"Invalid POP section"},{status:404});
 const db=(context.cloudflare.env as Env).DB;const f=await request.formData();const intent=String(f.get("intent")||"create");
 const num=(k:string)=>Number(f.get(k)||0);const str=(k:string,max=500)=>String(f.get(k)||"").trim().slice(0,max);
 const popId=num("pop_id");
 if (!isPopAdmin(actor)) {
  if (section === "add" || section === "list") return Response.json({error:"POP administration permission required"},{status:403});
  const ids=await scopedPopIds(db,actor.staffId);
  if (!ids.has(popId)) return Response.json({error:"POP is outside assigned scope"},{status:403});
 }
 if (!Number.isSafeInteger(popId) || popId < 0) return Response.json({error:"Invalid POP identifier"},{status:400});
 if (["add","list"].includes(section) && !["create","status"].includes(intent)) return Response.json({error:"Unsupported POP action"},{status:400});
 // All POP-scoped mutations must reference a real POP, including financial registers.
 if (!["add","list"].includes(section) && (!popId || !await db.prepare("SELECT id FROM pops WHERE id=?").bind(popId).first())) {
  return Response.json({error:"POP not found"},{status:400});
 }
 if(section==="add"||section==="list"){
  const name=str("name",120),code=str("pop_code",40).toUpperCase(),status=str("status",20),zone=num("zone_id")||null,sub=num("sub_zone_id")||null,box=num("box_id")||null;
  if(intent==="status"){
   const id=num("id");
   if(!Number.isSafeInteger(id)||id<=0||!["active","inactive","maintenance"].includes(status))return Response.json({error:"Invalid POP status"},{status:400});
   const existing=await db.prepare("SELECT id,status FROM pops WHERE id=?").bind(id).first<{id:number;status:string}>();
   if(!existing)return Response.json({error:"POP not found"},{status:404});
   if(existing.status!==status){
    await db.batch([
     db.prepare("UPDATE pops SET status=?,updated_at=datetime('now') WHERE id=?").bind(status,id),
     db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,"pop.status.update","branches","pop",String(id),JSON.stringify({previous_status:existing.status,status}))
    ]);
   }
   return Response.redirect(new URL("/pop/list",request.url),303);
  }
  if(!name||!code||!/^[-A-Z0-9_]{2,40}$/.test(code))return Response.json({error:"Enter a POP name and valid unique code."},{status:400});
  if(box){const r=await db.prepare("SELECT b.id FROM config_options b JOIN config_options s ON s.id=b.parent_id WHERE b.id=? AND b.category='box' AND s.id=? AND s.category='sub-zone' AND s.parent_id=?").bind(box,sub,zone).first();if(!r)return Response.json({error:"Selected Zone, Sub Zone and Box hierarchy does not match."},{status:400});}
  else if(sub){const r=await db.prepare("SELECT id FROM config_options WHERE id=? AND category='sub-zone' AND parent_id=?").bind(sub,zone).first();if(!r)return Response.json({error:"Selected Sub Zone does not belong to this Zone."},{status:400});}
  const popStatus=["active","inactive","maintenance"].includes(status)?status:"active";
  try{
   await db.batch([
    db.prepare("INSERT INTO pops(pop_code,name,address,zone_id,sub_zone_id,box_id,contact_person,phone,status,notes) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(code,name,str("address",300)||null,zone,sub,box,str("contact_person",120)||null,str("phone",30)||null,popStatus,str("notes",1000)||null),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,"pop.create","branches","pop",code,JSON.stringify({pop_code:code,name,zone_id:zone,sub_zone_id:sub,box_id:box,status:popStatus}))
   ]);
  }catch{return Response.json({error:"Could not save POP. POP code must be unique and audit must succeed."},{status:409});}
  return Response.redirect(new URL("/pop/list",request.url),303);
 }
 if(section==="tariff-config"){
  const name=str("name",120),charge=Number(f.get("monthly_charge")),from=str("effective_from",10),to=str("effective_to",10);
  if(!popId||!name||!Number.isFinite(charge)||charge<0)return Response.json({error:"Select POP, tariff name and a valid charge."},{status:400});
  if(!await db.prepare("SELECT id FROM pops WHERE id=?").bind(popId).first())return Response.json({error:"POP not found"},{status:400});
  const tariffStatus=str("status",20)==="inactive"?"inactive":"active";
  await db.batch([
   db.prepare("INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,effective_to,status,notes) VALUES(?,?,?,?,?,?,?)").bind(popId,name,charge,from||null,to||null,tariffStatus,str("notes",500)||null),
   db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,"pop.tariff.create","branches","pop_tariff",String(popId),JSON.stringify({pop_id:popId,name,monthly_charge:charge,effective_from:from||null,effective_to:to||null,status:tariffStatus}))
  ]);
 }else if(section==="funding"){
  const amount=Number(f.get("amount")),type=str("entry_type",20),date=str("entry_date",10),desc=str("description",300);
  if(!popId||!Number.isFinite(amount)||amount<=0||!["funding","expense"].includes(type)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!desc)return Response.json({error:"Enter valid POP, entry type, amount, date and description."},{status:400});
  await db.batch([
   db.prepare("INSERT INTO pop_funding(pop_id,entry_type,amount,reference,description,entry_date) VALUES(?,?,?,?,?,?)").bind(popId,type,amount,str("reference",100)||null,desc,date),
   db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,"pop.funding.create","branches","pop_funding",String(popId),JSON.stringify({pop_id:popId,entry_type:type,amount,reference:str("reference",100)||null,description:desc,entry_date:date}))
  ]);
 }else if(section==="payments"){
  const gateway=str("gateway",40),trx=str("transaction_ref",100),amount=Number(f.get("amount")),date=str("payment_date",10),customer=num("customer_id")||null,invoice=num("invoice_id")||null;
  if(!popId||!gateway||!trx||!Number.isFinite(amount)||amount<=0||!/^\d{4}-\d{2}-\d{2}$/.test(date))return Response.json({error:"Enter valid POP, gateway reference, amount and date."},{status:400});
  if(customer&&!await db.prepare("SELECT id FROM customers WHERE id=?").bind(customer).first())return Response.json({error:"Customer not found."},{status:400});
  if(invoice){
   const linked = await db.prepare("SELECT customer_id FROM invoices WHERE id=?").bind(invoice).first<{customer_id:number}>();
   if(!linked)return Response.json({error:"Invoice not found."},{status:400});
   if(customer && Number(linked.customer_id)!==customer)return Response.json({error:"Invoice does not belong to the selected customer."},{status:400});
   if(!customer)return Response.json({error:"Select the invoice customer to prevent an unassigned payment."},{status:400});
  }
  try{
   await db.batch([
    db.prepare("INSERT INTO client_pgw_payments(pop_id,customer_id,invoice_id,gateway,transaction_ref,amount,payment_date,notes) VALUES(?,?,?,?,?,?,?,?)").bind(popId,customer,invoice,gateway,trx,amount,date,str("notes",500)||null),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,"pop.pgw_payment.create","branches","client_pgw_payment",trx,JSON.stringify({pop_id:popId,customer_id:customer,invoice_id:invoice,gateway,transaction_ref:trx,amount,payment_date:date}))
   ]);
  }catch{return Response.json({error:"Duplicate gateway transaction reference or invalid record."},{status:409});}
 }else if(section==="settlement"){
  const gateway=str("gateway",40),ref=str("settlement_ref",100),gross=Number(f.get("gross_amount")),fee=Number(f.get("fee_amount")||0),net=Number(f.get("net_amount")),date=str("settlement_date",10);
  if(!popId||!gateway||!ref||!Number.isFinite(gross)||gross<0||!Number.isFinite(fee)||fee<0||!Number.isFinite(net)||net<0||Math.abs(gross-fee-net)>0.01||!/^\d{4}-\d{2}-\d{2}$/.test(date))return Response.json({error:"Amounts must satisfy gross − fee = net and date must be valid."},{status:400});
  try{
   await db.batch([
    db.prepare("INSERT INTO pgw_settlements(pop_id,gateway,settlement_ref,gross_amount,fee_amount,net_amount,settlement_date,notes) VALUES(?,?,?,?,?,?,?,?)").bind(popId,gateway,ref,gross,fee,net,date,str("notes",500)||null),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,"pop.settlement.create","branches","pgw_settlement",ref,JSON.stringify({pop_id:popId,gateway,settlement_ref:ref,gross_amount:gross,fee_amount:fee,net_amount:net,settlement_date:date}))
   ]);
  }catch{return Response.json({error:"Settlement reference must be unique or valid."},{status:409});}
 }else if(section==="notice"){
  const title=str("title",150),message=str("message",3000),status=str("status",20);
  if(!popId||!title||!message)return Response.json({error:"Select POP and enter notice title and message."},{status:400});
  const noticeStatus=["draft","published"].includes(status)?status:"draft";
  await db.batch([
   db.prepare("INSERT INTO pop_notices(pop_id,title,message,starts_at,ends_at,status) VALUES(?,?,?,?,?,?)").bind(popId,title,message,str("starts_at",30)||null,str("ends_at",30)||null,noticeStatus),
   db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,"pop.notice.create","branches","pop_notice",String(popId),JSON.stringify({pop_id:popId,title,status:noticeStatus,starts_at:str("starts_at",30)||null,ends_at:str("ends_at",30)||null}))
  ]);
 }else{return Response.json({error:"This section is read-only."},{status:400});}
 return Response.redirect(new URL("/pop/"+section,request.url),303);
}

function PopSelect({pops,t}:{pops:any[];t:(value:string)=>string}){return <select name="pop_id" required style={input} defaultValue=""><option value="">{t("Select POP")}</option>{pops.map(p=><option key={p.id} value={p.id}>{p.pop_code} — {p.name}</option>)}</select>}
function Table({headers,rows,t}:{headers:string[];rows:any[];t?:(value:string)=>string}){return <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:650}}><thead><tr>{headers.map(h=><th key={h} style={th}>{t?.(h)||h}</th>)}</tr></thead><tbody>{rows.length?rows.map((r,i)=><tr key={r.id||i}>{Object.entries(r).filter(([k])=>k!=="id").map(([k,v]:any,j)=><td key={j} style={td}>{v??"—"}</td>)}</tr>):<tr><td colSpan={headers.length} style={{...td,textAlign:"center",padding:25}}>{t?.("No records yet.")||"No records yet."}</td></tr>}</tbody></table></div>}
export default function PopPage(){
  const { t } = useUiLanguage();
 const {section,meta,pops,packages,zones,subzones,boxes,rows,assignedStaff,canManage}=useLoaderData<typeof loader>();
 const fields=(labels:string[])=>labels.map(x=><label key={x} style={{display:"grid",gap:5,fontSize:12,color:"#475569",textTransform:"capitalize"}}>{x.replaceAll("_"," ")}<input name={x} style={input}/></label>);
 return <div style={{maxWidth:1200}}>
 <div style={{marginBottom:18}}><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / POP</div><h1 style={{fontSize:25,margin:"7px 0"}}>{meta.title}</h1><p style={{color:"#64748b"}}>{meta.description}</p></div>
 <nav style={{display:"flex",gap:7,flexWrap:"wrap",marginBottom:18}}>{Object.entries(sections).map(([key,v])=><Link key={key} to={"/pop/"+key} style={{padding:"8px 11px",borderRadius:8,background:section===key?"#941b81":"#e8eef8",color:section===key?"white":"#334155",fontSize:12,fontWeight:700}}>{v.title}</Link>)}</nav>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:18}}>
 {section==="add"&&<Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}>{fields(["pop_code","name","address","contact_person","phone"])}<label style={{display:"grid",gap:5}}>{t("Zone")}<select name="zone_id" style={input}><option value="">{t("Select Zone")}</option>{zones.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Sub Zone")}<select name="sub_zone_id" style={input}><option value="">{t("Select Sub Zone")}</option>{subzones.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Box")}<select name="box_id" style={input}><option value="">{t("Select Box")}</option>{boxes.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Status")}<select name="status" style={input}><option>active</option><option>inactive</option><option>maintenance</option></select></label><label style={{display:"grid",gap:5}}>{t("Notes")}<input name="notes" style={input}/></label><button style={btn}>{t("Save POP")}</button></Form>}
 {section==="tariff-config"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["name","monthly_charge","effective_from","effective_to","notes"])}<label>{t("Status")}<select name="status" style={input}><option>active</option><option>inactive</option></select></label><button style={btn}>{t("Add Tariff")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Tariff","Monthly charge","From","To","Status","Notes"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Tariff:r.name,Charge:"৳"+r.monthly_charge,From:r.effective_from,To:r.effective_to,Status:r.status,Notes:r.notes}))} t={t}/></div></>}
 {section==="dashboard"&&<><div style={{display:"flex",gap:12,flexWrap:"wrap",marginBottom:18}}><div style={{padding:16,border:"1px solid #e2e8f0",borderRadius:10}}><strong>{pops.length}</strong><div>Visible POPs</div></div><div style={{padding:16,border:"1px solid #e2e8f0",borderRadius:10}}><strong>{new Set(assignedStaff.map((s:any)=>s.id)).size}</strong><div>Assigned Active Staff</div></div></div><Table headers={["Code","POP","Status","Branch"]} rows={pops.map((p:any)=>({id:p.id,Code:p.pop_code,POP:p.name,Status:p.status,Branch:p.branch_id||"Unassigned"}))} t={t}/><h2 style={{fontSize:17,marginTop:20}}>Assigned Staff</h2><Table headers={["Name","Role","Scope"]} rows={assignedStaff.map((s:any)=>({id:s.id,Name:s.name,Role:s.role,Scope:s.pop_id?"POP":"Branch"}))} t={t}/><p style={{fontSize:12,color:"#64748b"}}>Live PPPoE and financial cards will appear only after their POP-scoped data sources are verified.</p></>}
 {section==="package"&&<Table headers={["Package","Speed","Price","Duration","Status"]} rows={packages.map((p:any)=>({id:p.id,Package:p.name,Speed:p.speed_mbps+" Mbps",Price:"৳"+p.price,Duration:p.duration_days+" days",Status:p.is_active?"Active":"Inactive"}))} t={t}/>}
 {section==="list"&&<><Table headers={["Code","POP","Zone","Sub Zone","Box","Address","Phone","Status"]} rows={pops.map((p:any)=>({id:p.id,Code:p.pop_code,POP:p.name,Zone:p.zone_name,SubZone:p.sub_zone_name,Box:p.box_name,Address:p.address,Phone:p.phone,Status:p.status}))} t={t}/>{canManage&&<div style={{marginTop:12}}>{pops.map((p:any)=><Form key={p.id} method="post" style={{display:"inline-flex",gap:6,margin:"4px 6px 4px 0"}}><input type="hidden" name="intent" value="status"/><input type="hidden" name="id" value={p.id}/><select name="status" defaultValue={p.status} style={{...input,width:150}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="maintenance">{t("Maintenance")}</option></select><button style={{...btn,padding:"8px 10px"}}>Update {p.pop_code}</button></Form>)}</div>}</>}
 {section==="funding"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/><label>{t("Entry type")}<select name="entry_type" style={input}><option value="funding">{t("Funding")}</option><option value="expense">{t("Expense")}</option></select></label>{fields(["amount","reference","entry_date","description"])}<button style={btn}>{t("Save Entry")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Type","Amount","Reference","Date","Description"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Type:r.entry_type,Amount:"৳"+r.amount,Reference:r.reference,Date:r.entry_date,Description:r.description}))} t={t}/></div></>}
 {section==="payments"&&<><p style={{fontSize:12,color:"#9a5b12"}}>শুধু payment reference register হবে। Gateway verify না হওয়া পর্যন্ত invoice paid বা customer balance পরিবর্তন হবে না।</p><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["gateway","transaction_ref","amount","payment_date","customer_id","invoice_id","notes"])}<button style={btn}>{t("Register Reference")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Customer","Gateway","Reference","Amount","Date","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Customer:r.customer_name,Gateway:r.gateway,Reference:r.transaction_ref,Amount:"৳"+r.amount,Date:r.payment_date,Status:r.status}))} t={t}/></div></>}
 {section==="settlement"&&<><p style={{fontSize:12,color:"#9a5b12"}}>এটি settlement statement register। ব্যাংক বা gateway-তে কোনো টাকা স্থানান্তর করে না।</p><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["gateway","settlement_ref","gross_amount","fee_amount","net_amount","settlement_date","notes"])}<button style={btn}>{t("Save Settlement")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Gateway","Reference","Gross","Fee","Net","Date","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Gateway:r.gateway,Reference:r.settlement_ref,Gross:"৳"+r.gross_amount,Fee:"৳"+r.fee_amount,Net:"৳"+r.net_amount,Date:r.settlement_date,Status:r.status}))} t={t}/></div></>}
 {section==="notice"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["title","starts_at","ends_at"])}<label>{t("Status")}<select name="status" style={input}><option value="draft">{t("Draft")}</option><option value="published">{t("Published")}</option></select></label><label style={{gridColumn:"1/-1"}}>{t("Message")}<textarea name="message" required maxLength={3000} style={{...input,minHeight:100}}/></label><button style={btn}>{t("Save Notice")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Title","Message","Starts","Ends","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Title:r.title,Message:r.message,Starts:r.starts_at,Ends:r.ends_at,Status:r.status}))} t={t}/></div></>}
 </section>
 </div>;
}
