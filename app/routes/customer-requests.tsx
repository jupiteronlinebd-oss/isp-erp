import { getAdminSession, hasPermission, isSameOrigin } from "../lib/auth.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, redirect, useLoaderData, useActionData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

export async function loader({ context, request }: LoaderFunctionArgs) {
 const env=context.cloudflare.env as Env;
 const session=await getAdminSession(env,request);
 if(!session) throw redirect("/login");
 if(!hasPermission(session,"customers.view")&&!hasPermission(session,"customers.create")) throw new Response("Forbidden",{status:403});
 const [rows,pkgs,webRequests]=await Promise.all([
  env.DB.prepare("SELECT r.*,p.name AS package_name FROM customer_requests r LEFT JOIN packages p ON p.id=r.requested_package_id ORDER BY r.created_at DESC LIMIT 200").all(),
  env.DB.prepare("SELECT id,name FROM packages WHERE is_active=1 ORDER BY name").all(),
  env.DB.prepare("SELECT * FROM website_connection_requests ORDER BY created_at DESC LIMIT 200").all().catch((error:unknown)=>{if(String(error).includes("no such table"))return {results:[]};throw error;})
 ]);
 return {requests:rows.results,packages:pkgs.results,webRequests:webRequests.results};
}
export async function action({context,request}:ActionFunctionArgs) {
 const env=context.cloudflare.env as Env;
 const session=await getAdminSession(env,request);
 if(!session) throw redirect("/login");
 if(!hasPermission(session,"customers.create")) throw new Response("Forbidden",{status:403});
 if(!isSameOrigin(request)) throw new Response("Forbidden",{status:403});
 const f=await request.formData();
 const name=String(f.get("applicant_name")||"").trim().slice(0,150);
 const phone=String(f.get("phone")||"").trim().slice(0,30);
 const email=String(f.get("email")||"").trim().slice(0,150);
 const address=String(f.get("address")||"").trim().slice(0,500);
 const notes=String(f.get("notes")||"").trim().slice(0,2000);
 const type=String(f.get("request_type")||"new_connection");
 const raw=String(f.get("requested_package_id")||"");
 const packageId=raw?Number(raw):null;
 if(!name||!/^\+?[0-9][0-9\s-]{5,24}$/.test(phone)) return {error:"নাম ও সঠিক ফোন নম্বর দিন।"};
 if(!["new_connection","change_package","relocation","disconnection","other"].includes(type)) return {error:"আবেদনের ধরন সঠিক নয়।"};
 if(packageId!==null) {
  if(!Number.isSafeInteger(packageId)||packageId<=0) return {error:"প্যাকেজ সঠিক নয়।"};
  const pkg=await env.DB.prepare("SELECT id FROM packages WHERE id=? AND is_active=1").bind(packageId).first();
  if(!pkg) return {error:"নির্বাচিত প্যাকেজ পাওয়া যায়নি।"};
 }
 const number="JBD-REQ-"+crypto.randomUUID().slice(0,8).toUpperCase();
 await env.DB.prepare("INSERT INTO customer_requests(request_number,applicant_name,phone,email,address,requested_package_id,request_type,notes) VALUES(?,?,?,?,?,?,?,?)")
  .bind(number,name,phone,email||null,address||null,packageId,type,notes||null).run();
 return redirect("/customers/requests");
}
export default function CustomerRequestsPage() {
 const { t } = useUiLanguage();
 const {requests,packages,webRequests}=useLoaderData<typeof loader>();
 const result=useActionData<typeof action>();
 const field={width:"100%",padding:10,border:"1px solid #cbd5e1",borderRadius:8,boxSizing:"border-box" as const};
 const requestTypes=[["new_connection","New Connection"],["change_package","Change Package"],["relocation","Relocation"],["disconnection","Disconnection"],["other","Other"]] as const;
 const statusLabel=(value:string)=>t(value.replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase()));
 return <div style={{maxWidth:1100,margin:"0 auto"}}>
  <Link to="/customers" style={{color:"#941b81"}}>{t("← Client List")}</Link><h1>{t("New Request")}</h1>
  <p style={{color:"#64748b"}}>{t("Record a request for a new connection, package change, relocation or disconnection.")}</p>
  <section style={{background:"#fff",padding:18,border:"1px solid #e2e8f0",borderRadius:12,marginBottom:18}}>
   {result?.error&&<p role="alert" style={{color:"#b91c1c"}}>{t(result.error)}</p>}
   <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12}}>
    <label>{t("Applicant Name")}<input name="applicant_name" required maxLength={150} style={field}/></label>
    <label>{t("Phone")}<input name="phone" required inputMode="tel" maxLength={30} style={field}/></label>
    <label>{t("Email")}<input name="email" type="email" maxLength={150} style={field}/></label>
    <label>{t("Request Type")}<select name="request_type" style={field}>{requestTypes.map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}</select></label>
    <label>{t("Package")}<select name="requested_package_id" style={field}><option value="">{t("Not selected")}</option>{packages.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label>{t("Address")}<input name="address" maxLength={500} style={field}/></label>
    <label style={{gridColumn:"1/-1"}}>{t("Notes")}<textarea name="notes" maxLength={2000} style={field}/></label>
    <button type="submit" style={{padding:"11px 18px",background:"#941b81",color:"#fff",border:0,borderRadius:8,fontWeight:700}}>{t("Save Request")}</button>
   </Form>
  </section>
  <section style={{background:"#fff",padding:18,border:"1px solid #e2e8f0",borderRadius:12,overflowX:"auto",marginBottom:18}}>
   <h2>🌐 {t("New Website Connection Requests")} ({webRequests.length})</h2>
   <p>{t("Pending applications from jupiterbd.net. GPS is shown only when the applicant permits it.")}</p>
   <table style={{width:"100%",borderCollapse:"collapse",minWidth:1100}}><thead><tr>{["Request","Name","Phone","Address","Package","IP","Location","Status","Time"].map(x=><th key={x} style={{textAlign:"left",padding:10,borderBottom:"1px solid #e2e8f0"}}>{t(x)}</th>)}</tr></thead><tbody>{webRequests.map((r:any)=><tr key={r.id}>{[r.request_number,r.applicant_name,r.phone,r.address,r.package_name||"—",r.ip_address||"—",r.latitude!==null&&r.longitude!==null? <a target="_blank" rel="noopener noreferrer" href={"https://www.google.com/maps?q="+r.latitude+","+r.longitude}>{r.latitude}, {r.longitude}</a>:"—",r.status,r.created_at].map((v:any,i)=><td key={i} style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{v}</td>)}</tr>)}{webRequests.length===0&&<tr><td colSpan={9} style={{padding:20,textAlign:"center"}}>{t("No website requests yet.")}</td></tr>}</tbody></table>
  </section>
  <section style={{background:"#fff",padding:18,border:"1px solid #e2e8f0",borderRadius:12,overflowX:"auto"}}>
   <h2>{t("Recent Requests")} ({requests.length})</h2>
   <table style={{width:"100%",borderCollapse:"collapse",minWidth:700}}><thead><tr>{["Request No.","Applicant","Phone","Type","Package","Status","Created"].map(x=><th key={x} style={{textAlign:"left",padding:10,borderBottom:"1px solid #e2e8f0"}}>{t(x)}</th>)}</tr></thead>
   <tbody>{requests.map((r:any)=><tr key={r.id}>{[r.request_number,r.applicant_name,r.phone,statusLabel(r.request_type),r.package_name||"—",statusLabel(r.status),r.created_at].map((v:any,i)=><td key={i} style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{v}</td>)}</tr>)}{requests.length===0&&<tr><td colSpan={7} style={{padding:20,textAlign:"center"}}>{t("No requests yet.")}</td></tr>}</tbody></table>
  </section>
 </div>;
}
