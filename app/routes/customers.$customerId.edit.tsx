import { Form, Link, redirect, useLoaderData, useActionData } from "react-router";
import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";

export async function loader({context,params}:LoaderFunctionArgs){
 const id=Number(params.customerId); if(!Number.isSafeInteger(id)||id<=0) throw new Response("Not found",{status:404});
 const db=(context.cloudflare.env as Env).DB;
 const [customer,packages,zones,subzones,boxes]=await Promise.all([
  db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>(),
  db.prepare("SELECT id,name,speed_mbps,price FROM packages WHERE is_active=1 ORDER BY price").all(),
  db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all()
 ]);
 if(!customer) throw new Response("Not found",{status:404});
 const box=customer.box_id?await db.prepare("SELECT b.parent_id AS sub_zone_id, sz.parent_id AS zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id WHERE b.id=? AND b.category='box'").bind(customer.box_id).first<any>():null;
 return {customer,packages:packages.results,zones:zones.results,subzones:subzones.results,boxes:boxes.results,zoneId:String(box?.zone_id||""),subZoneId:String(box?.sub_zone_id||"")};
}
export async function action({context,params,request}:ActionFunctionArgs){
 const id=Number(params.customerId); if(!Number.isSafeInteger(id)||id<=0) throw new Response("Not found",{status:404});
 const f=await request.formData(); const get=(k:string,n=250)=>String(f.get(k)||"").trim().slice(0,n);
 const name=get("name",150),phone=get("phone",30),email=get("email",254),status=get("status",20),billing=get("billing_status",30);
 if(!name||!phone) return {error:"Name and phone are required."};
 if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return {error:"Email address is invalid."};
 if(!["active","inactive","left","blocked"].includes(status)) return {error:"Invalid client status."};
 if(!["pending","active","waived","suspended"].includes(billing)) return {error:"Invalid billing status."};
 const db=(context.cloudflare.env as Env).DB;
 const packageRaw=get("package_id"),boxRaw=get("box_id");
 const packageId=packageRaw?Number(packageRaw):null,boxId=boxRaw?Number(boxRaw):null;
 let bill=0;
 if(packageId!==null){if(!Number.isSafeInteger(packageId)||packageId<=0)return {error:"Invalid package."};const p=await db.prepare("SELECT price FROM packages WHERE id=? AND is_active=1").bind(packageId).first<any>();if(!p)return {error:"Package is unavailable."};bill=Number(p.price)||0;}
 if(boxId!==null){if(!Number.isSafeInteger(boxId)||boxId<=0)return {error:"Invalid Box."};const b=await db.prepare("SELECT b.id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.id=? AND b.category='box' AND b.status='active'").bind(boxId).first();if(!b)return {error:"Invalid Zone / Sub Zone / Box selection."};}
 const val=(k:string,n=500)=>get(k,n)||null;
 await db.prepare(`UPDATE customers SET name=?,phone=?,email=?,address=?,present_address=?,permanent_address=?,mobile_number=?,district=?,upazila=?,package_id=?,monthly_bill=?,box_id=?,status=?,billing_status=?,username=?,client_code=?,protocol_type=?,connection_type=?,server_name=?,expire_date=?,updated_at=datetime('now') WHERE id=?`).bind(
  name,phone,email||null,val("present_address")||val("permanent_address"),val("present_address"),val("permanent_address"),val("mobile_number",30),val("district",100),val("upazila",100),packageId,bill,boxId,status,billing,val("username",100),val("client_code",60),val("protocol_type",40),val("connection_type",60),val("server_name",100),val("expire_date",10),id
 ).run();
 return redirect(`/customers/${id}`);
}
const input:React.CSSProperties={width:"100%",boxSizing:"border-box",padding:10,border:"1px solid #cbd5e1",borderRadius:8,background:"#fff"};
const label:React.CSSProperties={display:"grid",gap:5,fontSize:12,color:"#475569"};
function Field({title,name,value,type="text",children}:any){return <label style={label}>{title}{children||<input name={name} type={type} defaultValue={value??""} style={input}/>}</label>}
export default function EditCustomer(){
 const {customer:c,packages,zones,subzones,boxes,zoneId,subZoneId}=useLoaderData<typeof loader>(); const result=useActionData<typeof action>();
 return <main style={{maxWidth:900,margin:"0 auto",color:"#243448"}}><Link to={`/customers/${c.id}`} style={{color:"#2563eb"}}>← Customer Profile</Link><h1 style={{fontSize:24}}>Edit Client #{c.id}</h1>{result?.error&&<p role="alert" style={{color:"#b91c1c"}}>{result.error}</p>}
 <Form method="post"><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:14,background:"#fff",padding:18,border:"1px solid #e2e8f0",borderRadius:12}}>
 <Field title="Customer Name" name="name" value={c.name}/><Field title="Phone" name="phone" value={c.phone}/><Field title="Email" name="email" type="email" value={c.email}/>
 <Field title="Present Address" name="present_address" value={c.present_address}/><Field title="Permanent Address" name="permanent_address" value={c.permanent_address}/><Field title="Mobile" name="mobile_number" value={c.mobile_number}/>
 <Field title="District" name="district" value={c.district}/><Field title="Upazila" name="upazila" value={c.upazila}/><Field title="Server" name="server_name" value={c.server_name}/>
 <Field title="Protocol" name="protocol_type" value={c.protocol_type}/><Field title="Connection Type" name="connection_type" value={c.connection_type}/><Field title="Username" name="username" value={c.username}/>
 <Field title="Client Code" name="client_code" value={c.client_code}/><Field title="Expire Date" name="expire_date" type="date" value={c.expire_date}/>
 <Field title="Package" name="package_id"><select name="package_id" defaultValue={c.package_id||""} style={input}><option value="">No package</option>{packages.map((p:any)=><option key={p.id} value={p.id}>{p.name} · {p.speed_mbps} Mbps · ৳{p.price}</option>)}</select></Field>
 <Field title="Zone" name="zone"><select defaultValue={zoneId} style={input} disabled><option value="">Not assigned</option>{zones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
 <Field title="Sub Zone" name="subzone"><select defaultValue={subZoneId} style={input} disabled><option value="">Not assigned</option>{subzones.filter((x:any)=>String(x.parent_id)===zoneId).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
 <Field title="Box" name="box_id"><select name="box_id" defaultValue={c.box_id||""} style={input}><option value="">Not assigned</option>{boxes.filter((x:any)=>String(x.parent_id)===subZoneId).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
 <Field title="Client Status" name="status"><select name="status" defaultValue={c.status||"active"} style={input}><option value="active">Active</option><option value="inactive">Inactive</option><option value="left">Left</option><option value="blocked">Blocked</option></select></Field>
 <Field title="Billing Status" name="billing_status"><select name="billing_status" defaultValue={c.billing_status||"pending"} style={input}><option value="pending">Pending</option><option value="active">Active</option><option value="waived">Waived</option><option value="suspended">Suspended</option></select></Field>
 </div><div style={{display:"flex",justifyContent:"flex-end",gap:10,marginTop:15}}><Link to={`/customers/${c.id}`} style={{padding:"10px 16px",border:"1px solid #cbd5e1",borderRadius:8}}>Cancel</Link><button type="submit" style={{padding:"10px 18px",background:"#21465e",color:"#fff",border:0,borderRadius:8,fontWeight:700}}>Save Changes</button></div></Form>
 <p style={{fontSize:11,color:"#64748b",marginTop:14}}>Financial balance and payment history cannot be edited here. Package price is taken from the selected active package.</p></main>;
}
