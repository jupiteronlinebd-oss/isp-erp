import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData } from "react-router";

const categories: Record<string,{title:string;description:string}> = {
  zone:{title:"Zone",description:"Service coverage zones"},
  "sub-zone":{title:"Sub Zone",description:"Subdivisions inside a service zone"},
  box:{title:"Box",description:"Fiber distribution boxes"},
  "connection-type":{title:"Connection Type",description:"Connection media and service types"},
  "client-type":{title:"Client Type",description:"Residential, corporate and other client categories"},
  "protocol-type":{title:"Protocol Type",description:"Network authentication and protocol types"},
  "billing-status":{title:"Billing Status",description:"Billing status labels used by operations"},
  package:{title:"Package",description:"Internet service package catalogue"},
  district:{title:"District",description:"District reference list"},
  upazila:{title:"Upazila",description:"Upazila reference list"},
};
export async function loader({context,params}:LoaderFunctionArgs){
 const type=String(params.type||"");
 const category=categories[type];
 if(!category) throw new Response("Not found",{status:404});
 const env=context.cloudflare.env as Env;
 const {results}=await env.DB.prepare("SELECT id,name,code,description,status,parent_id,created_at FROM config_options WHERE category=? ORDER BY name").bind(type).all();
 return {type,category,items:results};
}
export async function action({context,params,request}:ActionFunctionArgs){
 const type=String(params.type||"");
 if(!categories[type]) return Response.json({error:"Invalid configuration category"},{status:400});
 const origin=request.headers.get("Origin");
 if(origin && origin!==new URL(request.url).origin) return Response.json({error:"Invalid origin"},{status:403});
 const env=context.cloudflare.env as Env;
 const form=await request.formData();
 const intent=String(form.get("intent")||"create");
 const id=Number(form.get("id")||0);
 if(intent==="delete"){
  if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid record"},{status:400});
  await env.DB.prepare("DELETE FROM config_options WHERE id=? AND category=?").bind(id,type).run();
  return Response.redirect(new URL("/configuration/"+type,request.url).toString(),303);
 }
 const name=String(form.get("name")||"").trim().slice(0,120);
 const code=String(form.get("code")||"").trim().slice(0,60);
 const description=String(form.get("description")||"").trim().slice(0,500);
 const status=String(form.get("status")||"active");
 if(!name) return Response.json({error:"Name is required"},{status:400});
 if(!["active","inactive"].includes(status)) return Response.json({error:"Invalid status"},{status:400});
 try{
  if(intent==="update"){
   if(!Number.isSafeInteger(id)||id<1) return Response.json({error:"Invalid record"},{status:400});
   await env.DB.prepare("UPDATE config_options SET name=?,code=?,description=?,status=?,updated_at=datetime('now') WHERE id=? AND category=?").bind(name,code||null,description||null,status,id,type).run();
  }else{
   await env.DB.prepare("INSERT INTO config_options(category,name,code,description,status) VALUES(?,?,?,?,?)").bind(type,name,code||null,description||null,status).run();
  }
 }catch(e){return Response.json({error:"Could not save. This name may already exist."},{status:409});}
 return Response.redirect(new URL("/configuration/"+type,request.url).toString(),303);
}
export default function ConfigurationPage(){
 const {type,category,items}=useLoaderData<typeof loader>();
 return <div style={{maxWidth:1050}}>
  <div style={{marginBottom:20}}><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / Configuration</div><h1 style={{fontSize:25,margin:"7px 0"}}>{category.title}</h1><p style={{color:"#64748b"}}>{category.description}</p></div>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:18}}>
   <h2 style={{fontSize:16,marginTop:0}}>Add {category.title}</h2>
   <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:10}}>
    <input name="name" required maxLength={120} placeholder="Name" style={input}/>
    <input name="code" maxLength={60} placeholder="Code (optional)" style={input}/>
    <input name="description" maxLength={500} placeholder="Description (optional)" style={input}/>
    <select name="status" style={input}><option value="active">Active</option><option value="inactive">Inactive</option></select>
    <button style={button}>Save</button>
   </Form>
  </section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
   <h2 style={{fontSize:16,marginTop:0}}>Records ({items.length})</h2>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:620}}><thead><tr>{["Name","Code","Description","Status","Actions"].map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>
    {items.map((item:any)=><tr key={item.id}><td style={td}><strong>{item.name}</strong></td><td style={td}>{item.code||"—"}</td><td style={td}>{item.description||"—"}</td><td style={td}>{item.status}</td><td style={td}><Form method="post" style={{display:"inline-flex",gap:6,flexWrap:"wrap"}}><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={item.id}/><input name="name" defaultValue={item.name} required aria-label="Edit name" style={{...input,width:130}}/><input name="code" defaultValue={item.code||""} aria-label="Edit code" style={{...input,width:90}}/><input name="description" defaultValue={item.description||""} aria-label="Edit description" style={{...input,width:130}}/><select name="status" defaultValue={item.status} style={{...input,width:100}}><option value="active">Active</option><option value="inactive">Inactive</option></select><button style={button}>Update</button></Form><Form method="post" style={{display:"inline"}} onSubmit={(e:any)=>{if(!confirm("Delete this configuration record?"))e.preventDefault()}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={item.id}/><button style={danger}>Delete</button></Form></td></tr>)}
    {items.length===0&&<tr><td colSpan={5} style={{...td,textAlign:"center",padding:28,color:"#64748b"}}>No records yet. Add the first record above.</td></tr>}
   </tbody></table></div>
  </section>
 </div>
}
const input:React.CSSProperties={width:"100%",padding:"10px 11px",border:"1px solid #cbd5e1",borderRadius:8,minWidth:0};
const button:React.CSSProperties={padding:"10px 14px",border:0,borderRadius:8,background:"#2563eb",color:"#fff",fontWeight:700,cursor:"pointer"};
const danger:React.CSSProperties={...button,background:"#b91c1c"};
const th:React.CSSProperties={textAlign:"left",padding:10,background:"#f1f5f9",fontSize:12};
const td:React.CSSProperties={padding:10,borderBottom:"1px solid #e2e8f0",fontSize:13,verticalAlign:"top"};
