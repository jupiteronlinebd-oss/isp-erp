import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData } from "react-router";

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
   const r=await db.prepare("SELECT id AS operational_id,name,speed_mbps,price,duration_days,description,CASE WHEN is_active=1 THEN 'active' ELSE 'inactive' END AS status,created_at FROM packages ORDER BY name").all();
   items=r.results as any[];
 }else{
   const r=await db.prepare(`
     SELECT c.id,c.name,c.code,c.description,c.status,c.parent_id,c.created_at,p.name AS parent_name,c.operational_id
     FROM config_options c LEFT JOIN config_options p ON p.id=c.parent_id
     WHERE c.category=? ORDER BY c.name
   `).bind(type).all();
   items=r.results as any[];
 }
 let parents:any[]=[];
 if(type==="sub-zone") {
   const r=await db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all();
   parents=r.results as any[];
 } else if(type==="box") {
   const r=await db.prepare("SELECT id,name FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all();
   parents=r.results as any[];
 }
 return {type,category,items,parents};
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
       await db.prepare("UPDATE packages SET name=?,speed_mbps=?,price=?,duration_days=?,description=?,is_active=? WHERE id=?")
        .bind(name,speed,price,duration,description||null,status==="active"?1:0,id).run();
     }else{
       await db.prepare("INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active) VALUES(?,?,?,?,?,?)")
        .bind(name,speed,price,duration,description||null,status==="active"?1:0).run();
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

export default function ConfigurationPage(){
 const {type,category,items,parents}=useLoaderData<typeof loader>();
 const hasParent=type==="sub-zone"||type==="box";
 const isPackage=type==="package";
 const parentLabel=type==="sub-zone"?"Parent Zone":"Parent Sub Zone";
 return <div style={{maxWidth:1100}}>
  <div style={{marginBottom:20}}><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / Configuration</div><h1 style={{fontSize:25,margin:"7px 0"}}>{category.title}</h1><p style={{color:"#64748b"}}>{category.description}</p></div>
  {(type==="zone"||type==="sub-zone"||type==="box")&&<div style={{background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:10,padding:13,marginBottom:16,color:"#1e40af",fontWeight:600}}>Location hierarchy: Zone → Sub Zone → Box</div>}
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:18}}>
   <h2 style={{fontSize:16,marginTop:0}}>Add {category.title}</h2>
   <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:10}}>
    <input name="name" required maxLength={120} placeholder="Name" style={input}/>
    {isPackage?<><input name="speed_mbps" type="number" min="1" max="100000" required placeholder="Speed (Mbps)" style={input}/><input name="price" type="number" min="0" step="0.01" required placeholder="Monthly price (BDT)" style={input}/><input name="duration_days" type="number" min="1" max="3650" defaultValue="30" required placeholder="Duration (days)" style={input}/></>:<input name="code" maxLength={60} placeholder="Code (optional)" style={input}/>}
    {hasParent&&<select name="parent_id" required defaultValue="" style={input}><option value="">Select {parentLabel}</option>{parents.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
    <input name="description" maxLength={500} placeholder="Description (optional)" style={input}/>
    <select name="status" style={input}><option value="active">Active</option><option value="inactive">Inactive</option></select>
    <button style={button}>Save</button>
   </Form>
  </section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
   <h2 style={{fontSize:16,marginTop:0}}>Records ({items.length})</h2>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}><thead><tr>{(isPackage?["Name","Speed","Price (BDT)","Duration","Description","Status","Actions"]:["Name","Parent","Code","Description","Status","Actions"]).map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>
    {items.map((item:any)=><tr key={item.id||item.operational_id}>
     {isPackage?<><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.speed_mbps} Mbps</td><td style={td}>৳{item.price}</td><td style={td}>{item.duration_days} days</td><td style={td}>{item.description||"—"}</td><td style={td}>{item.status}</td></>:<><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.parent_name||"—"}</td><td style={td}>{item.code||"—"}</td><td style={td}>{item.description||"—"}</td><td style={td}>{item.status}</td></>}
     <td style={td}><Form method="post" style={{display:"inline-flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
      <input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={isPackage?item.operational_id:item.id}/>
      <input name="name" defaultValue={item.name} required aria-label="Edit name" style={{...input,width:125}}/>
      {isPackage?<><input name="speed_mbps" type="number" min="1" defaultValue={item.speed_mbps} required aria-label="Speed Mbps" style={{...input,width:90}}/><input name="price" type="number" min="0" step="0.01" defaultValue={item.price} required aria-label="Price BDT" style={{...input,width:95}}/><input name="duration_days" type="number" min="1" defaultValue={item.duration_days||30} required aria-label="Duration days" style={{...input,width:85}}/></>:<><input name="code" defaultValue={item.code||""} aria-label="Edit code" style={{...input,width:85}}/>{hasParent&&<select name="parent_id" defaultValue={String(item.parent_id||"")} required aria-label={parentLabel} style={{...input,width:145}}>{parents.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}</>}
      <input name="description" defaultValue={item.description||""} aria-label="Edit description" style={{...input,width:110}}/>
      <select name="status" defaultValue={item.status} style={{...input,width:95}}><option value="active">Active</option><option value="inactive">Inactive</option></select>
      <button style={button}>Update</button>
     </Form>
     <Form method="post" style={{display:"inline"}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={isPackage?item.operational_id:item.id}/><input type="hidden" name="name" value={item.name}/><input type="hidden" name="speed_mbps" value={item.speed_mbps||1}/><input type="hidden" name="price" value={item.price||0}/><input type="hidden" name="duration_days" value={item.duration_days||30}/><button style={danger}>Delete</button></Form></td>
    </tr>)}
    {items.length===0&&<tr><td colSpan={7} style={{...td,textAlign:"center",padding:28,color:"#64748b"}}>No records yet. Add the first record above.</td></tr>}
   </tbody></table></div>
  </section>
 </div>
}
const input:React.CSSProperties={width:"100%",padding:"10px 11px",border:"1px solid #cbd5e1",borderRadius:8,minWidth:0};
const button:React.CSSProperties={padding:"10px 14px",border:0,borderRadius:8,background:"#2563eb",color:"#fff",fontWeight:700,cursor:"pointer"};
const danger:React.CSSProperties={...button,background:"#b91c1c"};
const th:React.CSSProperties={textAlign:"left",padding:10,background:"#f1f5f9",fontSize:12};
const td:React.CSSProperties={padding:10,borderBottom:"1px solid #e2e8f0",fontSize:13,verticalAlign:"top"};
