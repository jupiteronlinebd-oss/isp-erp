import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData } from "react-router";
import { useMemo, useState } from "react";

const categories: Record<string,{title:string;description:string}> = {
  zone:{title:"Zone",description:"Top-level service area"},
  "sub-zone":{title:"Sub Zone",description:"A Sub Zone belongs to exactly one Zone"},
  box:{title:"Box",description:"A Box belongs to exactly one Sub Zone"},
  "connection-type":{title:"Connection Type",description:"Connection media and service types"},
  "client-type":{title:"Client Type",description:"Residential, corporate and other client categories"},
  "protocol-type":{title:"Protocol Type",description:"Network authentication and protocol types"},
  "billing-status":{title:"Billing Status",description:"Billing status labels used by operations"},
  package:{title:"Package",description:"Operational internet service packages"},
  district:{title:"District",description:"District reference list"},
  upazila:{title:"Upazila",description:"Upazila reference list"},
};

export async function loader({context,params}:LoaderFunctionArgs){
 const type=String(params.type||"");
 const category=categories[type];
 if(!category) throw new Response("Not found",{status:404});
 const db=(context.cloudflare.env as Env).DB;
 let items:any[]=[];
 if(type==="package"){
   const r=await db.prepare("SELECT id AS operational_id,name,speed_mbps,price,duration_days,description,mikrotik_router_id,mikrotik_profile_name,CASE WHEN is_active=1 THEN 'active' ELSE 'inactive' END AS status,created_at FROM packages ORDER BY name").all();
   items=r.results as any[];
 }else{
   const r=await db.prepare(`
     SELECT c.id,c.name,c.code,c.description,c.status,c.parent_id,c.created_at,p.name AS parent_name,c.operational_id,z.name AS zone_name,z.id AS zone_id
     FROM config_options c
     LEFT JOIN config_options p ON p.id=c.parent_id
     LEFT JOIN config_options z ON z.id=p.parent_id AND z.category='zone'
     WHERE c.category=? ORDER BY c.name
   `).bind(type).all();
   items=r.results as any[];
 }
 let parents:any[]=[];
 if(type==="sub-zone") {
   const r=await db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all();
   parents=r.results as any[];
 } else if(type==="box") {
   const r=await db.prepare("SELECT sz.id,sz.name,sz.parent_id AS zone_id,z.name AS zone_name FROM config_options sz JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE sz.category='sub-zone' AND sz.status='active' ORDER BY z.name,sz.name").all();
   parents=r.results as any[];
 }
 const routers=type==="package"?(await db.prepare("SELECT id,name FROM erp_mikrotik_routers WHERE is_active=1 ORDER BY name").all()).results||[]:[];
 const profiles=type==="package"?(await db.prepare("SELECT router_id,profile_name,rate_limit FROM mikrotik_ppp_profiles ORDER BY profile_name").all()).results||[]:[];
 return {type,category,items,parents,routers,profiles};
}

export async function action({context,params,request}:ActionFunctionArgs){
 const type=String(params.type||"");
 if(!categories[type]) return Response.json({error:"Invalid configuration category"},{status:400});
 const db=(context.cloudflare.env as Env).DB;
 const form=await request.formData();
 const intent=String(form.get("intent")||"create");
 const id=Number(form.get("id")||0);
 if(type==="package"){
   const name=String(form.get("name")||"").trim().slice(0,120);
   const description=String(form.get("description")||"").trim().slice(0,500);
   const speed=Number(form.get("speed_mbps"));
   const price=Number(form.get("price"));
   const duration=Number(form.get("duration_days")||30);
   const status=String(form.get("status")||"active");
   const routerId=Number(form.get("mikrotik_router_id")||0);
   const profileName=String(form.get("mikrotik_profile_name")||"").trim();
   if(intent!=="delete"){
    if(!Number.isSafeInteger(routerId)||routerId<1||!profileName)return Response.json({error:"Select a synced MikroTik router and PPPoE profile."},{status:400});
    const validProfile=await db.prepare("SELECT 1 AS ok FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id AND r.is_active=1 WHERE p.router_id=? AND p.profile_name=?").bind(routerId,profileName).first();
    if(!validProfile)return Response.json({error:"This profile is not in the latest successful sync. Sync again before saving."},{status:400});
   }
   if(!name||!Number.isSafeInteger(speed)||speed<1||speed>100000||!Number.isFinite(price)||price<0||price>100000000||!Number.isSafeInteger(duration)||duration<1||duration>3650||!["active","inactive"].includes(status))
     return Response.json({error:"Enter a valid name, speed, price, duration and status."},{status:400});
   try{
     if(intent==="delete"){
       if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid package"},{status:400});
       const used=await db.prepare("SELECT id FROM customers WHERE package_id=? UNION ALL SELECT id FROM invoices WHERE package_id=? LIMIT 1").bind(id,id).first();
       if(used) return Response.json({error:"Cannot delete: this package is used by customers or invoices. Set it inactive instead."},{status:409});
       await db.prepare("DELETE FROM packages WHERE id=?").bind(id).run();
     }else if(intent==="update"){
       if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid package"},{status:400});
       await db.prepare("UPDATE packages SET name=?,speed_mbps=?,price=?,duration_days=?,description=?,is_active=?,mikrotik_router_id=?,mikrotik_profile_name=? WHERE id=?")
        .bind(name,speed,price,duration,description||null,status==="active"?1:0,routerId,profileName,id).run();
     }else{
       await db.prepare("INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active,mikrotik_router_id,mikrotik_profile_name) VALUES(?,?,?,?,?,?,?,?)")
        .bind(name,speed,price,duration,description||null,status==="active"?1:0,routerId,profileName).run();
     }
   }catch{return Response.json({error:"Could not save package. Check for duplicate or invalid values."},{status:409});}
   return Response.redirect(new URL("/configuration/package",request.url).toString(),303);
 }
 if(intent==="delete"){
  if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid record"},{status:400});
  const item=await db.prepare("SELECT id,name,operational_id FROM config_options WHERE id=? AND category=?").bind(id,type).first<any>();
  if(!item) return Response.json({error:"Record not found"},{status:404});
  const child=await db.prepare("SELECT id FROM config_options WHERE parent_id=? LIMIT 1").bind(id).first();
  if(child) return Response.json({error:"Cannot delete: child Sub Zone or Box records still depend on this record"},{status:409});
  if(type==="box"){
   const customer=await db.prepare("SELECT id FROM customers WHERE box_id=? LIMIT 1").bind(id).first();
   if(customer) return Response.json({error:"Cannot delete: customers are assigned to this Box"},{status:409});
  }
  if(type==="zone" && item.operational_id){
   await db.prepare("DELETE FROM zones WHERE id=? AND NOT EXISTS (SELECT 1 FROM customer_locations WHERE zone=?)").bind(item.operational_id,item.name).run();
  }
  await db.prepare("DELETE FROM config_options WHERE id=? AND category=?").bind(id,type).run();
  return Response.redirect(new URL("/configuration/"+type,request.url).toString(),303);
 }
 const name=String(form.get("name")||"").trim().slice(0,120);
 const code=String(form.get("code")||"").trim().slice(0,60);
 const description=String(form.get("description")||"").trim().slice(0,500);
 const status=String(form.get("status")||"active");
 const rawParent=String(form.get("parent_id")||"");
 const parentId=rawParent?Number(rawParent):null;
 if(!name) return Response.json({error:"Name is required"},{status:400});
 if(!["active","inactive"].includes(status)) return Response.json({error:"Invalid status"},{status:400});
 if(type==="zone" && parentId!==null) return Response.json({error:"Zone cannot have a parent"},{status:400});
 if(type==="sub-zone" || type==="box"){
  const expected=type==="sub-zone"?"zone":"sub-zone";
  if(!parentId || !Number.isSafeInteger(parentId) || parentId<1) return Response.json({error:"Select the parent "+expected},{status:400});
  const parent=await db.prepare("SELECT id FROM config_options WHERE id=? AND category=? AND status='active'").bind(parentId,expected).first();
  if(!parent) return Response.json({error:"Selected parent is invalid or inactive"},{status:400});
 }
 try{
  if(intent==="update"){
   if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid record"},{status:400});
   const old=await db.prepare("SELECT id,name,operational_id FROM config_options WHERE id=? AND category=?").bind(id,type).first<any>();
   if(!old) return Response.json({error:"Record not found"},{status:404});
   if(parentId===id) return Response.json({error:"A record cannot be its own parent"},{status:400});
   await db.prepare("UPDATE config_options SET name=?,code=?,description=?,status=?,parent_id=?,updated_at=datetime('now') WHERE id=? AND category=?")
    .bind(name,code||null,description||null,status,parentId,id,type).run();
   if(type==="zone" && old.operational_id){
     await db.prepare("UPDATE zones SET name=?,description=?,status=? WHERE id=?").bind(name,description||null,status,old.operational_id).run();
   }
  }else{
   const result=await db.prepare("INSERT INTO config_options(category,name,code,description,status,parent_id) VALUES(?,?,?,?,?,?)")
    .bind(type,name,code||null,description||null,status,parentId).run();
   if(type==="zone"){
     const z=await db.prepare("INSERT INTO zones(name,description,status) VALUES(?,?,?)").bind(name,description||null,status).run();
     await db.prepare("UPDATE config_options SET operational_id=? WHERE id=?").bind(Number(z.meta?.last_row_id),Number(result.meta?.last_row_id)).run();
   }
  }
 }catch(e){return Response.json({error:"Could not save. Check for duplicate names and valid parent selection."},{status:409});}
 return Response.redirect(new URL("/configuration/"+type,request.url).toString(),303);
}

type BoxItem={id:number;name:string;description:string|null;status:string;parent_id:number;parent_name:string;zone_id:number;zone_name:string};
type BoxParent={id:number;name:string;zone_id:number;zone_name:string};

function BoxConfiguration({items,parents}:{items:BoxItem[];parents:BoxParent[]}){
 const {t}=useUiLanguage();
 const [modalOpen,setModalOpen]=useState(false);
 const [editing,setEditing]=useState<BoxItem|null>(null);
 const [zoneId,setZoneId]=useState("");
 const [subZoneId,setSubZoneId]=useState("");
 const [formKey,setFormKey]=useState(0);
 const [search,setSearch]=useState("");
 const [page,setPage]=useState(1);
 const pageSize=10;
 const zones=useMemo(()=>Array.from(new Map(parents.map((p)=>[p.zone_id,{id:p.zone_id,name:p.zone_name}])).values()),[parents]);
 const filtered=useMemo(()=>items.filter((item)=>[item.name,item.parent_name,item.zone_name,item.description||""].some((v)=>v.toLowerCase().includes(search.trim().toLowerCase()))),[items,search]);
 const pageCount=Math.max(1,Math.ceil(filtered.length/pageSize));
 const visible=filtered.slice((page-1)*pageSize,page*pageSize);
 function openAdd(){setEditing(null);setZoneId("");setSubZoneId("");setFormKey((n)=>n+1);setModalOpen(true);}
 function openEdit(item:BoxItem){setEditing(item);setZoneId(String(item.zone_id));setSubZoneId(String(item.parent_id));setFormKey((n)=>n+1);setModalOpen(true);}
 return <div style={{maxWidth:1100,fontSize:13}}>
  <div style={{marginBottom:14,display:"flex",alignItems:"flex-end",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
   <div><div style={{fontSize:11,color:"#718096"}}>Configuration / Box</div><h1 style={{fontSize:20,margin:"5px 0"}}>Configure Box</h1></div>
   <button type="button" onClick={openAdd} style={button}>＋ Add Box</button>
  </div>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14}}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,marginBottom:12,flexWrap:"wrap"}}>
    <label style={{fontSize:12,color:"#41566c"}}>Show <select aria-label="Rows per page" defaultValue="10" disabled style={{...input,width:75,padding:"7px 8px",margin:"0 5px"}}><option>10</option></select> entries</label>
    <label style={{fontSize:12,color:"#41566c"}}>Search: <input value={search} onChange={(e)=>{setSearch(e.target.value);setPage(1);}} style={{...input,width:190,marginLeft:6}}/></label>
   </div>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:720}}>
    <thead><tr>{["Serial","Box","Sub Zone","Zone","Details","Action"].map((title)=><th key={title} style={boxTh}>{title}</th>)}</tr></thead>
    <tbody>{visible.map((item,index)=><tr key={item.id}>
     <td style={boxTd}>{(page-1)*pageSize+index+1}</td><td style={boxTd}><strong>{item.name}</strong></td><td style={boxTd}>{item.parent_name||"—"}</td><td style={boxTd}>{item.zone_name||"—"}</td><td style={boxTd}>{item.description||"—"}</td>
     <td style={boxTd}><div style={{display:"flex",gap:8}}>
      <button type="button" aria-label={"Edit "+item.name} onClick={()=>openEdit(item)} style={editButton}>✎</button>
      <Form method="post" onSubmit={(event)=>{if(!window.confirm("Delete this Box?"))event.preventDefault();}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={item.id}/><button type="submit" aria-label={"Delete "+item.name} style={deleteButton}>🗑</button></Form>
     </div></td>
    </tr>)}
    {visible.length===0&&<tr><td colSpan={6} style={{...boxTd,textAlign:"center",padding:28,color:"#64748b"}}>No Box records found.</td></tr>}
    </tbody></table></div>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,marginTop:14,color:"#526273",fontSize:13,flexWrap:"wrap"}}>
    <span>Showing {filtered.length?((page-1)*pageSize+1):0} to {Math.min(page*pageSize,filtered.length)} of {filtered.length} entries</span>
    <div style={{display:"flex",gap:6,alignItems:"center"}}>
     <button type="button" disabled={page<=1} onClick={()=>setPage(page-1)} style={pageButton}>{t("Previous")}</button><span style={{padding:"7px 11px",background:"#2196f3",color:"white",borderRadius:4}}>{page} / {pageCount}</span><button type="button" disabled={page>=pageCount} onClick={()=>setPage(page+1)} style={pageButton}>{t("Next")}</button>
    </div>
   </div>
  </section>
  {modalOpen&&<div role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget)setModalOpen(false);}} style={modalBackdrop}>
   <section role="dialog" aria-modal="true" aria-labelledby="box-dialog-title" style={modalPanel}>
     <header style={modalHeader}><h2 id="box-dialog-title" style={{margin:0,fontSize:16}}>{editing?"Edit Box":"Add Box"}</h2><button type="button" aria-label="Close" onClick={()=>setModalOpen(false)} style={modalClose}>×</button></header>
     <Form key={formKey} method="post" onSubmit={()=>setModalOpen(false)} style={{padding:16}}>
     <input type="hidden" name="intent" value={editing?"update":"create"}/>{editing&&<input type="hidden" name="id" value={editing.id}/>}
     <input type="hidden" name="status" value={editing?.status||"active"}/><input type="hidden" name="code" value={editing?.code||""}/>
     <div style={{display:"grid",gap:10}}>
      <label style={fieldLabel}>{t("Zone")} <span style={{color:"#dc2626"}}>*</span><select required value={zoneId} onChange={(e)=>{setZoneId(e.target.value);setSubZoneId("");}} style={fieldInput}><option value="">Select</option>{zones.map((z)=><option key={z.id} value={z.id}>{z.name}</option>)}</select></label>
      <label style={fieldLabel}>{t("Sub Zone")} <span style={{color:"#dc2626"}}>*</span><select required name="parent_id" value={subZoneId} onChange={(e)=>setSubZoneId(e.target.value)} style={fieldInput}><option value="">Select</option>{parents.filter((p)=>String(p.zone_id)===zoneId).map((p)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label style={fieldLabel}>Box <span style={{color:"#dc2626"}}>*</span><input name="name" required maxLength={120} defaultValue={editing?.name||""} style={fieldInput}/></label>
      <label style={fieldLabel}>{t("Details")} <span style={{fontWeight:400,color:"#738196"}}>(optional)</span><textarea name="description" maxLength={500} defaultValue={editing?.description||""} rows={3} style={{...fieldInput,resize:"vertical"}}/></label>
     </div>
     <footer style={{display:"flex",justifyContent:"space-between",gap:12,marginTop:16}}>
      <button type="button" onClick={()=>{setEditing(null);setZoneId("");setSubZoneId("");setFormKey((n)=>n+1);}} style={clearButton}>Reset/Clear</button>
      <div style={{display:"flex",gap:10}}><button type="button" onClick={()=>setModalOpen(false)} style={pageButton}>Close</button><button type="submit" style={button}>{editing?"Update":"Save"}</button></div>
     </footer>
    </Form>
   </section>
  </div>}
 </div>;
}


function PackageMikrotikProfileFields({routers,profiles,defaultRouterId="",defaultProfileName=""}:{routers:any[];profiles:any[];defaultRouterId?:number|string;defaultProfileName?:string}){
 const [routerId,setRouterId]=useState(String(defaultRouterId||""));
 const [profileRows,setProfileRows]=useState<any[]>(profiles.filter((p:any)=>String(p.router_id)===String(defaultRouterId||"")));
 const [profileName,setProfileName]=useState(defaultProfileName);
 const [message,setMessage]=useState("");
 async function sync(){
  if(!routerId){setMessage("Select a router first.");return;}
  setMessage("Syncing from MikroTik...");
  try{
   const body=new FormData();body.set("router_id",routerId);
   const response=await fetch("/api/mikrotik/ppp-profiles",{method:"POST",body});
   const data=await response.json();
   if(!response.ok||!data.success)throw new Error(data.error||"Sync failed");
   const next=(data.profiles||[]).map((p:any)=>({...p,router_id:Number(routerId)}));
   setProfileRows(next);setProfileName("");setMessage("Successfully synced "+data.count+" profile(s).");
  }catch(e){setMessage(e instanceof Error?e.message:"Profile sync failed.");}
 }
 return <div style={{display:"grid",gap:7,minWidth:180}}>
  <select name="mikrotik_router_id" required value={routerId} onChange={e=>{setRouterId(e.target.value);setProfileName("");setProfileRows(profiles.filter((p:any)=>String(p.router_id)===e.target.value));setMessage("");}} style={input} aria-label="MikroTik Router">
   <option value="">Select MikroTik Router</option>{routers.map((r:any)=><option key={r.id} value={r.id}>{r.name}</option>)}
  </select>
  <select name="mikrotik_profile_name" required value={profileName} onChange={e=>setProfileName(e.target.value)} style={input} aria-label="MikroTik PPPoE Profile">
   <option value="">Select synced PPPoE Profile</option>{profileRows.map((p:any)=><option key={p.profile_name||p.name} value={p.profile_name||p.name}>{p.profile_name||p.name}{p.rate_limit?" — "+p.rate_limit:""}</option>)}
  </select>
  <button type="button" onClick={sync} style={{...button,whiteSpace:"nowrap"}}>Sync PPPoE Profiles</button>
  {message&&<small style={{color:message.startsWith("Successfully")?"#15803d":"#64748b"}}>{message}</small>}
 </div>;
}

export default function ConfigurationPage(){
  const { t } = useUiLanguage();
 const {type,category,items,parents,routers,profiles}=useLoaderData<typeof loader>();
 const hasParent=type==="sub-zone"||type==="box";
 const isPackage=type==="package";
 const parentLabel=type==="sub-zone"?"Parent Zone":"Parent Sub Zone";
 if(type==="box") return <BoxConfiguration items={items} parents={parents}/>;
 return <div style={{maxWidth:1100,fontSize:13}}>
  <div style={{marginBottom:14}}><div style={{fontSize:11,color:"#718096"}}>JupiterBD ERP / Configuration</div><h1 style={{fontSize:20,margin:"5px 0"}}>{category.title}</h1><p style={{fontSize:12,color:"#64748b",margin:"0 0 12px"}}>{category.description}</p></div>
  {(type==="zone"||type==="sub-zone"||type==="box")&&<div style={{background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:10,padding:13,marginBottom:16,color:"#1e40af",fontWeight:600}}>Location hierarchy: Zone → Sub Zone → Box</div>}
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14,marginBottom:14}}>
   <h2 style={{fontSize:14,margin:"0 0 10px"}}>Add {category.title}</h2>
   <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:8}}>
    <input name="name" required maxLength={120} placeholder="Name" style={input}/>
    {isPackage?<><input name="speed_mbps" type="number" min="1" max="100000" required placeholder="Speed (Mbps)" style={input}/><input name="price" type="number" min="0" step="0.01" required placeholder="Monthly price (BDT)" style={input}/><input name="duration_days" type="number" min="1" max="3650" defaultValue="30" required placeholder="Duration (days)" style={input}/><PackageMikrotikProfileFields routers={routers} profiles={profiles}/></>:<input name="code" maxLength={60} placeholder="Code (optional)" style={input}/>}
    {hasParent&&<select name="parent_id" required defaultValue="" style={input}><option value="">Select {parentLabel}</option>{parents.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
    <input name="description" maxLength={500} placeholder="Description (optional)" style={input}/>
    <select name="status" style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>
    <button style={button}>Save</button>
   </Form>
  </section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14}}>
   <h2 style={{fontSize:14,margin:"0 0 10px"}}>Records ({items.length})</h2>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}><thead><tr>{(isPackage?["Name","Speed","Price (BDT)","Duration","Description","Status","Actions"]:["Name","Parent","Code","Description","Status","Actions"]).map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>
    {items.map((item:any)=><tr key={item.id||item.operational_id}>
     {isPackage?<><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.speed_mbps} Mbps</td><td style={td}>৳{item.price}</td><td style={td}>{item.duration_days} days</td><td style={td}>{item.description||"—"}</td><td style={td}>{item.status}</td></>:<><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.parent_name||"—"}</td><td style={td}>{item.code||"—"}</td><td style={td}>{item.description||"—"}</td><td style={td}>{item.status}</td></>}
     <td style={td}><Form method="post" style={{display:"inline-flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
      <input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={isPackage?item.operational_id:item.id}/>
      <input name="name" defaultValue={item.name} required aria-label="Edit name" style={{...input,width:125}}/>
      {isPackage?<><input name="speed_mbps" type="number" min="1" defaultValue={item.speed_mbps} required aria-label="Speed Mbps" style={{...input,width:90}}/><input name="price" type="number" min="0" step="0.01" defaultValue={item.price} required aria-label="Price BDT" style={{...input,width:95}}/><input name="duration_days" type="number" min="1" defaultValue={item.duration_days||30} required aria-label="Duration days" style={{...input,width:85}}/><PackageMikrotikProfileFields routers={routers} profiles={profiles} defaultRouterId={item.mikrotik_router_id||""} defaultProfileName={item.mikrotik_profile_name||""}/></>:<><input name="code" defaultValue={item.code||""} aria-label="Edit code" style={{...input,width:85}}/>{hasParent&&<select name="parent_id" defaultValue={String(item.parent_id||"")} required aria-label={parentLabel} style={{...input,width:145}}>{parents.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}</>}
      <input name="description" defaultValue={item.description||""} aria-label="Edit description" style={{...input,width:110}}/>
      <select name="status" defaultValue={item.status} style={{...input,width:95}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>
      <button style={button}>Update</button>
     </Form>
     <Form method="post" style={{display:"inline"}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={isPackage?item.operational_id:item.id}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="speed_mbps" value={item.speed_mbps||1}/><input type="hidden" name="price" value={item.price||0}/><input type="hidden" name="duration_days" value={item.duration_days||30}/><button style={danger}>{t("Delete")}</button></Form></td>
    </tr>)}
    {items.length===0&&<tr><td colSpan={7} style={{...td,textAlign:"center",padding:28,color:"#64748b"}}>No records yet. Add the first record above.</td></tr>}
   </tbody></table></div>
  </section>
 </div>
}
const input:React.CSSProperties={width:"100%",padding:"7px 9px",border:"1px solid #cbd5e1",borderRadius:6,minWidth:0,fontSize:12.5};
const button:React.CSSProperties={padding:"8px 12px",border:0,borderRadius:7,background:"#941b81",color:"#fff",fontSize:12.5,fontWeight:600,cursor:"pointer"};
const danger:React.CSSProperties={...button,background:"#b91c1c"};
const th:React.CSSProperties={textAlign:"left",padding:"8px 9px",background:"#f1f5f9",fontSize:11.5};
const td:React.CSSProperties={padding:"8px 9px",borderBottom:"1px solid #e2e8f0",fontSize:12,verticalAlign:"top"};

const boxTh:React.CSSProperties={textAlign:"left",padding:"8px 9px",background:"#1e415c",color:"#fff",fontSize:11.5,border:"1px solid #e2e8f0"};
const boxTd:React.CSSProperties={padding:"8px 9px",borderBottom:"1px solid #e2e8f0",fontSize:12,verticalAlign:"middle"};
const editButton:React.CSSProperties={border:0,background:"transparent",color:"#16a34a",fontSize:15,cursor:"pointer"};
const deleteButton:React.CSSProperties={border:0,background:"transparent",color:"#dc2626",fontSize:14,cursor:"pointer"};
const pageButton:React.CSSProperties={padding:"6px 9px",border:"1px solid #cbd5e1",borderRadius:5,background:"#fff",color:"#43536a",fontSize:12,cursor:"pointer"};
const fieldLabel:React.CSSProperties={display:"grid",gap:5,fontSize:11.5,fontWeight:700,color:"#52677c",textTransform:"uppercase"};
const fieldInput:React.CSSProperties={width:"100%",padding:"7px 9px",border:"1px solid #cbd5e1",borderRadius:5,fontSize:12.5,fontWeight:400,color:"#243447",textTransform:"none"};
const modalBackdrop:React.CSSProperties={position:"fixed",inset:0,zIndex:1000,background:"rgba(15,23,42,.45)",display:"flex",justifyContent:"center",alignItems:"center",padding:16};
const modalPanel:React.CSSProperties={width:"min(820px,100%)",maxHeight:"calc(100vh - 32px)",overflowY:"auto",background:"#fff",borderRadius:4,boxShadow:"0 12px 40px rgba(15,23,42,.25)"};
const modalHeader:React.CSSProperties={background:"#1e415c",color:"#fff",padding:"10px 16px",display:"flex",alignItems:"center",justifyContent:"space-between"};
const modalClose:React.CSSProperties={background:"transparent",border:0,color:"#fff",fontSize:22,cursor:"pointer",lineHeight:1};
const clearButton:React.CSSProperties={padding:"8px 14px",border:"1px solid #ef4444",borderRadius:20,background:"#fff",color:"#ef4444",fontSize:12,fontWeight:600,cursor:"pointer"};
