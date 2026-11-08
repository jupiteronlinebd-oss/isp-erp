import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
export async function loader({context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env;
 const [customers,staff,schedules]=await Promise.all([
  env.DB.prepare("SELECT id,name,phone FROM customers ORDER BY name LIMIT 1000").all(),
  env.DB.prepare("SELECT id,name FROM staff WHERE is_active=1 ORDER BY name LIMIT 500").all(),
  env.DB.prepare("SELECT s.*,c.name AS customer_name,c.phone,st.name AS staff_name FROM customer_schedules s JOIN customers c ON c.id=s.customer_id LEFT JOIN staff st ON st.id=s.assigned_staff_id ORDER BY s.scheduled_at DESC LIMIT 200").all()
 ]);
 return {customers:customers.results,staff:staff.results,schedules:schedules.results};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as Env;const f=await request.formData();
 const customerId=Number(f.get("customer_id"));const staffRaw=String(f.get("assigned_staff_id")||"");const staffId=staffRaw?Number(staffRaw):null;
 const purpose=String(f.get("purpose")||"");const scheduledAt=String(f.get("scheduled_at")||"").trim();const notes=String(f.get("notes")||"").trim().slice(0,1500);
 if(!Number.isSafeInteger(customerId)||customerId<=0)return {error:"Customer নির্বাচন করুন।"};
 if(!["installation","maintenance","complaint_visit","relocation","other"].includes(purpose))return {error:"Visit purpose সঠিক নয়।"};
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledAt)||!Number.isFinite(Date.parse(scheduledAt)))return {error:"সঠিক schedule date ও time দিন।"};
 const customer=await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(customerId).first();if(!customer)return {error:"Customer পাওয়া যায়নি।"};
 if(staffId!==null){if(!Number.isSafeInteger(staffId)||staffId<=0)return {error:"Staff নির্বাচন সঠিক নয়।"};const staff=await env.DB.prepare("SELECT id FROM staff WHERE id=? AND is_active=1").bind(staffId).first();if(!staff)return {error:"Active staff পাওয়া যায়নি।"};}
 const number="JBD-SCH-"+crypto.randomUUID().slice(0,8).toUpperCase();
 await env.DB.prepare("INSERT INTO customer_schedules(schedule_number,customer_id,assigned_staff_id,purpose,scheduled_at,notes) VALUES(?,?,?,?,?,?)").bind(number,customerId,staffId,purpose,scheduledAt.replace("T"," ")+":00",notes||null).run();
 return redirect("/customers/scheduler");
}
export default function CustomerSchedulerPage(){
  const { t } = useUiLanguage();
 const {customers,staff,schedules}=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 const field={width:"100%",padding:10,border:"1px solid #cbd5e1",borderRadius:8,boxSizing:"border-box" as const};
 return <div style={{maxWidth:1150,margin:"0 auto"}}><Link to="/customers" style={{color:"#2563eb"}}>{t("← Client List")}</Link><h1>{t("Customer Scheduler")}</h1><p style={{color:"#64748b"}}>নতুন connection installation, maintenance ও customer visit schedule করুন।</p>
 <section style={{background:"#fff",padding:18,border:"1px solid #e2e8f0",borderRadius:12,marginBottom:18}}>{result?.error&&<p role="alert" style={{color:"#b91c1c"}}>{result.error}</p>}
 <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12}}>
 <label>{t("Customer")}<select name="customer_id" required style={field}><option value="">{t("Select customer")}</option>{customers.map((c:any)=><option key={c.id} value={c.id}>#{c.id} · {c.name} · {c.phone}</option>)}</select></label>
 <label>{t("Visit Purpose")}<select name="purpose" required style={field}><option value="installation">{t("New Installation")}</option><option value="maintenance">{t("Maintenance")}</option><option value="complaint_visit">{t("Complaint Visit")}</option><option value="relocation">{t("Relocation")}</option><option value="other">{t("Other")}</option></select></label>
 <label>{t("Schedule Date & Time")}<input name="scheduled_at" type="datetime-local" required style={field}/></label>
 <label>{t("Assign Staff")}<select name="assigned_staff_id" style={field}><option value="">{t("Unassigned")}</option>{staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
 <label style={{gridColumn:"1/-1"}}>{t("Notes")}<textarea name="notes" maxLength={1500} style={field}/></label><button type="submit" style={{padding:"11px 18px",background:"#2563eb",color:"#fff",border:0,borderRadius:8,fontWeight:700}}>{t("Create Schedule")}</button></Form></section>
 <section style={{background:"#fff",padding:18,border:"1px solid #e2e8f0",borderRadius:12,overflowX:"auto"}}><h2>{t("Schedules")} ({schedules.length})</h2><table style={{width:"100%",borderCollapse:"collapse",minWidth:800}}><thead><tr>{["Schedule","Customer","Phone","Purpose","Date & Time","Staff","Status"].map(x=><th key={x} style={{textAlign:"left",padding:10,borderBottom:"1px solid #e2e8f0"}}>{x}</th>)}</tr></thead><tbody>{schedules.map((s:any)=><tr key={s.id}>{[s.schedule_number,s.customer_name,s.phone,s.purpose.replaceAll("_"," "),s.scheduled_at,s.staff_name||"Unassigned",s.status].map((v:any,i)=><td key={i} style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{v}</td>)}</tr>)}{schedules.length===0&&<tr><td colSpan={7} style={{padding:20,textAlign:"center"}}>{t("No schedules yet.")}</td></tr>}</tbody></table></section></div>;
}
