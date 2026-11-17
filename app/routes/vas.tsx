import { useUiLanguage } from "../lib/use-ui-language";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

type VasRow = { id:number; name:string; description:string|null; price:number; billing_cycle:"monthly"|"one_time"; is_active:number; package_count:number };

async function canManage(env:AuthEnv,request:Request){
  const session=await getStaffSession(env,request);
  if(!session)throw new Response("Unauthorized",{status:401});
  return session.role==="admin"||session.role==="super_admin";
}

export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as AuthEnv;
  const manage=await canManage(env,request);
  const result=await env.DB.prepare("SELECT v.id,v.name,v.description,v.price,v.billing_cycle,v.is_active,COUNT(pvs.package_id) AS package_count FROM vas_services v LEFT JOIN package_vas_services pvs ON pvs.vas_service_id=v.id GROUP BY v.id ORDER BY v.name").all<VasRow>();
  return {services:result.results||[],canManage:manage};
}

export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as AuthEnv;
  if(!await canManage(env,request))return Response.json({error:"Only an administrator can manage VAS services."},{status:403});
  const form=await request.formData();
  const intent=String(form.get("intent")||"create");
  const id=Number(form.get("id")||0);
  if(intent==="delete"){
    if(!Number.isSafeInteger(id)||id<1)return Response.json({error:"Invalid VAS service."},{status:400});
    const used=await env.DB.prepare("SELECT package_id FROM package_vas_services WHERE vas_service_id=? LIMIT 1").bind(id).first();
    if(used)return Response.json({error:"This VAS is linked to a package. Disable it instead of deleting it."},{status:409});
    await env.DB.prepare("DELETE FROM vas_services WHERE id=?").bind(id).run();
    return redirect("/modules/vas");
  }
  const name=String(form.get("name")||"").trim().slice(0,120);
  const description=String(form.get("description")||"").trim().slice(0,500);
  const price=Number(form.get("price")||0);
  const billingCycle=String(form.get("billing_cycle")||"monthly");
  const status=String(form.get("status")||"active");
  if(!name||!Number.isFinite(price)||price<0||price>100000000||!(["monthly","one_time"].includes(billingCycle))||!(["active","inactive"].includes(status)))
    return Response.json({error:"Enter a valid VAS name, price, billing cycle, and status."},{status:400});
  try{
    if(intent==="update"){
      if(!Number.isSafeInteger(id)||id<1)return Response.json({error:"Invalid VAS service."},{status:400});
      await env.DB.prepare("UPDATE vas_services SET name=?,description=?,price=?,billing_cycle=?,is_active=?,updated_at=datetime('now') WHERE id=?").bind(name,description||null,price,billingCycle,status==="active"?1:0,id).run();
    }else{
      await env.DB.prepare("INSERT INTO vas_services(name,description,price,billing_cycle,is_active) VALUES(?,?,?,?,?)").bind(name,description||null,price,billingCycle,status==="active"?1:0).run();
    }
  }catch{return Response.json({error:"Could not save this VAS. Check that its name is unique."},{status:409});}
  return redirect("/modules/vas");
}

export default function VasPage(){
  const {t}=useUiLanguage();
  const {services,canManage}=useLoaderData<typeof loader>();
  const actionData=useActionData<typeof action>() as {error?:string}|undefined;
  const navigation=useNavigation();
  const busy=navigation.state!=="idle";
  return <main style={{maxWidth:1100,display:"grid",gap:14,color:"#18364d"}}>
    <header><div style={{fontSize:11,color:"#718096"}}>{t("JupiterBD ERP / Settings / Configuration")}<//div><h1 style={{fontSize:20,margin:"5px 0"}}>{t("Value Added Services")}</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Manage optional services and choose how each package offers them to customers.")}<//p></header>
    {actionData?.error&&<div role="alert" style={{padding:10,borderRadius:8,background:"#fff1f0",color:"#a33b35",fontSize:12}}>{actionData.error}</div>}
    {canManage&&<section style={card}><h2 style={{fontSize:14,margin:"0 0 10px"}}>{t("Add VAS")}<//h2><Form method="post" style={grid}>
      <input name="name" required maxLength={120} placeholder={t("Service name (e.g. Static IP)")} style={input}/>
      <input name="price" type="number" min="0" max="100000000" step="0.01" defaultValue="0" aria-label={t("Price in BDT")} placeholder={t("Price (BDT)")} style={input}/>
      <select name="billing_cycle" defaultValue="monthly" style={input}><option value="monthly">Monthly</option><option value="one_time">{t("One time")}<//option></select>
      <input name="description" maxLength={500} placeholder={t("Description (optional)")} style={input}/>
      <button disabled={busy} style={button}>{t("Add VAS")}<//button>
    </Form></section>}
    <section style={card}><h2 style={{fontSize:14,margin:"0 0 10px"}}>VAS Services ({services.length})</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}><thead><tr>{["Service","Price","Billing","Packages","Status","Actions"].map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>
      {services.map((service:VasRow)=><tr key={service.id}><td style={td}><strong>{service.name}</strong><div style={{fontSize:11,color:"#718096"}}>{service.description||"—"}</div></td><td style={td}>৳{Number(service.price).toFixed(2)}</td><td style={td}>{service.billing_cycle==="one_time"?"One time":"Monthly"}</td><td style={td}>{service.package_count}</td><td style={td}>{service.is_active?"Active":"Inactive"}</td><td style={td}>{canManage?<div style={{display:"grid",gap:6,minWidth:250}}>
        <Form method="post" style={{display:"grid",gridTemplateColumns:"1fr 90px 100px 100px auto",gap:5,alignItems:"center"}}><input type="hidden" name="intent" value="update"/><input type="hidden" name="id" value={service.id}/><input name="name" defaultValue={service.name} required maxLength={120} aria-label={t("VAS name")} style={input}/><input name="price" type="number" min="0" max="100000000" step="0.01" defaultValue={service.price} aria-label={t("VAS price")} style={input}/><select name="billing_cycle" defaultValue={service.billing_cycle} aria-label={t("Billing cycle")} style={input}><option value="monthly">Monthly</option><option value="one_time">{t("One time")}<//option></select><select name="status" defaultValue={service.is_active?"active":"inactive"} aria-label="Status" style={input}><option value="active">Active</option><option value="inactive">Inactive</option></select><button disabled={busy} style={button}>Save</button><input name="description" defaultValue={service.description||""} maxLength={500} aria-label="Description" style={{...input,gridColumn:"1/-1"}}/></Form>
        {service.package_count===0&&<Form method="post" onSubmit={event=>{if(!window.confirm("Delete this VAS service?"))event.preventDefault();}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={service.id}/><button disabled={busy} style={danger}>Delete</button></Form>}
      </div>:<span style={{color:"#64748b"}}>{t("View only")}<//span>}</td></tr>)}
      {!services.length&&<tr><td colSpan={6} style={{...td,textAlign:"center",padding:24,color:"#64748b"}}>{t("No VAS services yet.")}<//td></tr>}
    </tbody></table></div></section>
    <p style={{fontSize:11,color:"#64748b",margin:0}}>VAS selection on a package records whether the service is added automatically or offered for manual selection. It does not change an existing customer's services by itself.</p>
  </main>;
}

const card:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:10,padding:14};
const grid:React.CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:8,alignItems:"center"};
const input:React.CSSProperties={width:"100%",minWidth:0,padding:"8px 9px",border:"1px solid #cbd5e1",borderRadius:7,fontSize:12,boxSizing:"border-box"};
const button:React.CSSProperties={padding:"8px 11px",border:0,borderRadius:7,background:"#941b81",color:"#fff",fontSize:12,fontWeight:700,cursor:"pointer"};
const danger:React.CSSProperties={...button,background:"#b91c1c"};
const th:React.CSSProperties={textAlign:"left",padding:9,background:"#1e415c",color:"#fff",fontSize:11};
const td:React.CSSProperties={padding:9,borderBottom:"1px solid #e2e8f0",fontSize:12,verticalAlign:"top"};
