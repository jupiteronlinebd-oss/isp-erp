import { useFetcher, Link, useLoaderData } from "react-router";
import { useEffect, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { readDailyBillingPreflight } from "../lib/daily-billing-preflight";
import { collectSystemHealth, readScheduledSystemHealth, systemUpdateMasterLink } from "../lib/system-health.server.mjs";
import { readStorageGovernance } from "../lib/storage-governance.server";

async function readSettings(db:D1Database) {
  const rows=await db.prepare("SELECT key,value FROM settings WHERE key IN ('auto_off_enabled','auto_off_time_dhaka','auto_off_grace_days')").all<{key:string;value:string}>();
  const values=Object.fromEntries((rows.results||[]).map(row=>[row.key,row.value]));
  const time=/^(?:[01]\d|2[0-3]):(?:[0-5]\d)$/.test(values.auto_off_time_dhaka||"")?values.auto_off_time_dhaka:"00:05";
  const grace=Number(values.auto_off_grace_days);
  return { auto_off_enabled: values.auto_off_enabled==="true", auto_off_time_dhaka: time,
    auto_off_grace_days: Number.isInteger(grace)&&grace>=0&&grace<=90?grace:7 };
}
const isAdmin=(role:string)=>role==="admin"||role==="super_admin";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session)throw new Response("Authentication required",{status:401});
  if(!isAdmin(session.role))throw new Response("Administrator access required",{status:403});
  const [settings,preview]=await Promise.all([readSettings(env.DB),readDailyBillingPreflight(env.DB,new Date())]);
  // Global operational counters must never be exposed to branch-scoped staff.
  const health=session.role==="super_admin"?await collectSystemHealth(env.DB,readStorageGovernance):null;
  const scheduledHealth=session.role==="super_admin"?await readScheduledSystemHealth((env as AuthEnv & {CACHE?:KVNamespace}).CACHE):null;
  const updateCenter=session.role==="super_admin"?systemUpdateMasterLink((env as AuthEnv & {ERP_SYSTEM_UPDATE_ORIGIN?:string}).ERP_SYSTEM_UPDATE_ORIGIN,new URL(request.url).origin):null;
  return {settings,preview,health,scheduledHealth,updateCenter};
}

export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid origin"},{status:403});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
  if(!isAdmin(session.role))return Response.json({success:false,error:"Administrator access required"},{status:403});
  let input:Record<string,unknown>;
  try {
    const value:unknown=await request.json();
    if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid data");
    input=value as Record<string,unknown>;
  }catch{return Response.json({success:false,error:"Invalid JSON data"},{status:400});}
  const time=String(input.auto_off_time_dhaka||"");
  const grace=input.auto_off_grace_days;
  if(typeof input.auto_off_enabled!=="boolean"||!(/^(?:[01]\d|2[0-3]):(?:00|05|10|15|20|25|30|35|40|45|50|55)$/.test(time))
     ||typeof grace!=="number"||!Number.isInteger(grace)||grace<0||grace>90
     ||(input.auto_off_enabled&&input.confirmed!==true))
    return Response.json({success:false,error:"Choose a five-minute Bangladesh time, grace period 0–90 days and confirm before enabling."},{status:400});
  const entries=[["auto_off_enabled",input.auto_off_enabled?"true":"false"],["auto_off_time_dhaka",time],["auto_off_grace_days",String(grace)]];
  const updates=entries.map(([key,value])=>env.DB.prepare(
    "INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at"
  ).bind(key,value));
  updates.push(env.DB.prepare(
    "INSERT INTO system_logs(level,category,message,entity_type,staff_id) VALUES('info','billing',?,'automatic_activity',?)"
  ).bind("Automatic Activity updated: Auto OFF "+(input.auto_off_enabled?"ON":"OFF")+", Dhaka "+time+", grace "+grace+"d",session.staffId));
  await env.DB.batch(updates);
  return Response.json({success:true,message:"Automatic Activity settings saved."},{headers:{"Cache-Control":"no-store"}});
}

export default function AutomaticActivityPage() {
  const {t,language}=useUiLanguage();
  const {settings,preview,health,scheduledHealth,updateCenter}=useLoaderData<typeof loader>();
  const l=(en:string,bn:string)=>language==="bn"?bn:en;
  const fetcher=useFetcher<{success?:boolean;message?:string;error?:string}>();
  const [enabled,setEnabled]=useState(settings.auto_off_enabled);
  const [time,setTime]=useState(settings.auto_off_time_dhaka);
  const [grace,setGrace]=useState(settings.auto_off_grace_days);
  const [confirmed,setConfirmed]=useState(false);
  useEffect(()=>{if(fetcher.data?.success)setConfirmed(false);},[fetcher.data]);
  const save=(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    fetcher.submit({auto_off_enabled:enabled,auto_off_time_dhaka:time,auto_off_grace_days:grace,confirmed},{method:"POST",encType:"application/json"});
  };
  const field:React.CSSProperties={display:"block",fontSize:13,fontWeight:700,color:"#334155",marginBottom:6};
  const input:React.CSSProperties={width:"100%",maxWidth:320,border:"1px solid #cbd5e1",borderRadius:8,padding:10,fontSize:14,color:"#0f172a",background:"#fff"};
  return <main style={{maxWidth:1030,margin:"0 auto",padding:"18px 14px 32px",color:"#173047"}}>
    <h1 style={{fontSize:24,margin:"4px 0 6px"}}>{t("Automatic Activity")}</h1>
    <p style={{fontSize:13,color:"#64748b",marginBottom:18}}>{t("Bangladesh time (Asia/Dhaka) · Admin-controlled billing and expiry activity.")}</p>
    {health&&<section id="system-health-recovery" className="erp-system-health" data-erp-section="system-health-recovery" style={{border:"1px solid currentColor",borderRadius:12,padding:16,marginBottom:16,background:"Canvas",color:"CanvasText"}}>
      <h2 style={{fontSize:18,margin:"0 0 8px"}}>{l("System Health & Recovery","সিস্টেম হেলথ ও রিকভারি")}</h2>
      <p style={{fontSize:13}}>{l("Read-only operational checks. Missing evidence is unknown, not healthy.","শুধু তথ্য যাচাই করা হয়। তথ্য না থাকলে অজানা দেখাবে, সচল নয়।")}</p>
      <p style={{fontSize:12}}>{l("Checked","যাচাই")}: {new Date(health.checkedAt).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"})} · {l("Hourly snapshot","ঘণ্টাভিত্তিক পরীক্ষা")}: {scheduledHealth?new Date(scheduledHealth.checkedAt).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"}):l("No recent verified snapshot","সাম্প্রতিক যাচাইকৃত তথ্য নেই")}</p>
      {scheduledHealth?.signals&&<div style={{margin:"8px 0",fontSize:12,border:"1px solid currentColor",borderRadius:8,padding:8}}>
        <strong>{l("Recorded hourly review signals","ঘণ্টাভিত্তিক যাচাইয়ের সংকেত")}</strong>
        <p style={{margin:"4px 0"}}>{[
          [l("Core schema","মূল স্কিমা"),scheduledHealth.signals.schemaReview],
          [l("Invoice sample","ইনভয়েস নমুনা"),scheduledHealth.signals.invoiceReview],
          [l("Recorded storage","সংরক্ষিত স্টোরেজ"),scheduledHealth.signals.storageReview]
        ].map(([name,value])=>name+": "+(value===true?l("Review needed","যাচাই প্রয়োজন"):value===false?l("No sampled warning","নমুনায় সতর্কতা নেই"):l("Unknown / no evidence","অজানা / তথ্য নেই"))).join(" · ")}</p>
        <p style={{margin:"4px 0"}}>{l("Recorded log sample","সংরক্ষিত লগ নমুনা")}: {scheduledHealth.signals.logSampled===null?l("No evidence","তথ্য নেই"):scheduledHealth.signals.logErrors+" / "+scheduledHealth.signals.logSampled+" "+l("error-level records","এরর পর্যায়ের রেকর্ড")} · {scheduledHealth.signals.logFreshness==="within-24h"?l("Within 24 hours at check","পরীক্ষার সময় গত ২৪ ঘণ্টার মধ্যে"):scheduledHealth.signals.logFreshness==="older-than-24h"?l("Older than 24 hours at check","পরীক্ষার সময় ২৪ ঘণ্টার বেশি পুরোনো"):l("Age unknown / no records","সময় অজানা / রেকর্ড নেই")}</p>
        <small>{l("Previous bounded sample, not live health or automatic repair.","আগের সীমিত নমুনা; লাইভ হেলথ বা স্বয়ংক্রিয় সংশোধনের প্রমাণ নয়।")}</small>
      </div>}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10}}>
        {[
          [l("D1 database","ডেটাবেস"),health.database.status==="responding"?l("Responding","সাড়া দিচ্ছে"):health.database.status==="failed"?l("Probe failed","পরীক্ষা ব্যর্থ"):l("Unknown","অজানা"),health.database.latencyMs===null?null:health.database.latencyMs+" ms"],
          [l("Recent log sample","সাম্প্রতিক লগের নমুনা"),health.logs.sampled===null?l("Unknown","অজানা"):health.logs.sampled===0?l("No records","রেকর্ড নেই"):String(health.logs.errors)+" "+l("errors","এরর"),health.logs.sampled===null?null:l("Sampled rows","নমুনার সংখ্যা")+": "+health.logs.sampled+" · "+l("Warnings","সতর্কতা")+": "+health.logs.warnings],
          [l("Log evidence age","লগ তথ্যের সময়"),health.logs.freshness==="within-24h"?l("Within 24 hours","গত ২৪ ঘণ্টার মধ্যে"):health.logs.freshness==="older-than-24h"?l("Older than 24 hours","২৪ ঘণ্টার বেশি পুরোনো"):health.logs.freshness==="no-records"?l("No records","রেকর্ড নেই"):l("Unknown","অজানা"),health.logs.latestAt?new Date(health.logs.latestAt).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"}):null],
          [l("Latest router telemetry receipt","সর্বশেষ রাউটার টেলিমেট্রি"),health.networkReceipt.status==="recorded"?l("Receipt recorded","তথ্য পাওয়া গেছে"):health.networkReceipt.status==="no-records"?l("No records","রেকর্ড নেই"):l("Unknown","অজানা"),health.networkReceipt.receivedAt?new Date(health.networkReceipt.receivedAt).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"}):null],
          [l("Latest backup run","সর্বশেষ ব্যাকআপ"),health.backup.status,health.backup.completedAt?new Date(health.backup.completedAt).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"})+" · "+l("Recorded run, not restore proof","ব্যাকআপ রেকর্ড, রিস্টোরের প্রমাণ নয়"):l("No verified completion time","যাচাইকৃত সমাপ্তির সময় নেই")],
          [l("Invoice structure sample","ইনভয়েস তথ্যের নমুনা"),health.invoiceStructure.status==="unknown"?l("Unknown","অজানা"):health.invoiceStructure.status==="no-records"?l("No records","রেকর্ড নেই"):health.invoiceStructure.status==="review-needed"?l("Review needed","যাচাই প্রয়োজন"):l("No sampled anomalies","নমুনায় অসংগতি নেই"),health.invoiceStructure.sampled===null?null:l("Rows checked","পরীক্ষিত রেকর্ড")+": "+health.invoiceStructure.sampled+(health.invoiceStructure.truncated?" ("+l("limited sample","সীমিত নমুনা")+")":"")+" · "+l("Non-numeric amount","অসংখ্যাগত বিল")+": "+health.invoiceStructure.invalidAmounts+" · "+l("Missing client reference","ক্লায়েন্ট রেফারেন্স নেই")+": "+health.invoiceStructure.missingCustomers+" · "+l("Not payment reconciliation","পেমেন্ট মিলানোর পরীক্ষা নয়")],
          [l("Recorded storage usage","সংরক্ষিত স্টোরেজ তথ্য"),health.storage.usagePercent===null?l("Unknown","অজানা"):health.storage.usagePercent+"%",health.storage.status==="recorded-warning"?l("Capacity review required","স্টোরেজ যাচাই প্রয়োজন"):l("Not a live quota measurement","লাইভ কোটার পরিমাপ নয়")]
        ].map(([title,value,detail])=><div key={title} style={{border:"1px solid currentColor",borderRadius:8,padding:10,overflowWrap:"anywhere"}}><small>{title}</small><strong style={{display:"block",fontSize:18,marginTop:5}}>{value}</strong>{detail&&<small>{detail}</small>}</div>)}
      </div>
      <section aria-label={l("Module schema checks","মডিউল স্কিমা পরীক্ষা")} style={{marginTop:14}}>
        <h3 style={{fontSize:15,margin:"0 0 6px"}}>{l("Module schema checks","মডিউল স্কিমা পরীক্ষা")}</h3>
        <p style={{fontSize:12}}>{l("Checks core table presence only. It does not prove module availability, permissions, data integrity or live connectivity.","শুধু মূল টেবিল আছে কি না যাচাই করে। মডিউলের কার্যকারিতা, অনুমতি, তথ্যের নির্ভুলতা বা লাইভ সংযোগের প্রমাণ নয়।")}</p>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:8}}>
          {health.moduleSchema.map(item=>{
            const labels:Record<string,string>={customers:l("Clients & documents","ক্লায়েন্ট ও নথি"),billing:l("Billing","বিলিং"),payments:l("Payments","পেমেন্ট"),security:l("Staff & RBAC","স্টাফ ও অনুমতি"),locations:l("Branch & POP","ব্রাঞ্চ ও POP"),network:l("Network","নেটওয়ার্ক"),btrc:l("BTRC reports","BTRC রিপোর্ট"),hrm:l("HRM","HRM"),portal:l("Portal & support","পোর্টাল ও সাপোর্ট"),inventory:l("Inventory","ইনভেন্টরি")};
            return <div key={item.module} style={{border:"1px solid currentColor",borderRadius:8,padding:8,overflowWrap:"anywhere"}}>
              <small>{labels[item.module]||item.module}</small>
              <strong style={{display:"block",fontSize:13}}>{item.status==="schema-present"?l("Core tables present","মূল টেবিল আছে"):item.status==="schema-incomplete"?l("Schema review needed","স্কিমা যাচাই প্রয়োজন"):l("Unknown","অজানা")}</strong>
              {item.present!==null&&<small>{item.present}/{item.expected} {l("tables","টেবিল")}</small>}
            </div>
          })}
        </div>
      </section>
      <p style={{fontSize:12}}>{l("Log counts are limited to the last 200 records, not all errors or confirmed bugs. Recent log or telemetry receipts do not prove full monitoring coverage. Backup success does not prove restore readiness.","লগের হিসাব সর্বশেষ ২০০টি রেকর্ডের; এটি মোট বাগের সংখ্যা নয়। সাম্প্রতিক লগ বা টেলিমেট্রি সবকিছু সচল থাকার প্রমাণ নয়। ব্যাকআপ সফল হলেও রিস্টোর পরীক্ষা আলাদা প্রয়োজন।")}</p>
      <div style={{display:"flex",flexWrap:"wrap",gap:12}}>
        <Link to="/backup-settings">{l("Backup & Recovery","ব্যাকআপ ও রিকভারি")}</Link><Link to="/storage-governance">{l("Storage Governance","স্টোরেজ")}</Link><Link to="/security-activity">{l("Security Activity","নিরাপত্তা লগ")}</Link><Link to="/billing/daily-operations">{l("Billing Audit Preview","বিলিং যাচাই প্রিভিউ")}</Link><Link to="/network/online-clients">{l("Network Monitoring","নেটওয়ার্ক মনিটরিং")}</Link><Link to="/jos-ai">{l("Jos AI assistance","Jos AI সহায়তা")}</Link>
      </div>
      <div data-erp-section="system-update-preview" style={{marginTop:14,padding:12,border:"1px solid currentColor",borderRadius:8}}>
        <strong>{l("System Update & Feature Preview","সিস্টেম আপডেট ও নতুন ফিচার প্রিভিউ")}</strong>
        <p style={{fontSize:13}}>{l("Preview and review an exact new release before activating it. New features require approval even when automatic updates are requested.","নতুন ফিচার লাইভ করার আগে নির্দিষ্ট ভার্সন দেখে অনুমোদন করুন। অটো আপডেট চালু থাকলেও নতুন ফিচারের অনুমোদন প্রয়োজন।")}</p>
        {updateCenter?<a href={updateCenter} target="_blank" rel="noopener noreferrer">{l("Open System Update & Preview Center","সিস্টেম আপডেট ও প্রিভিউ সেন্টার খুলুন")}</a>:<span>{l("Independent update controller not configured","স্বাধীন আপডেট কন্ট্রোলার এখনো কনফিগার করা হয়নি")}</span>}
      </div>
      <p style={{fontSize:12}}>{l("Automated fixes, verified restore, security audit and central update/rollback execution are not yet certified. Jos AI remains advisory only.","স্বয়ংক্রিয় সংশোধন, রিস্টোর, নিরাপত্তা অডিট ও সেন্ট্রাল আপডেট/রোলব্যাক এখনো পূর্ণ যাচাইকৃত নয়। Jos AI শুধু পরামর্শ দেবে।")}</p>
    </section>}
    <section style={{background:"#fff",border:"1px solid #dce6ed",borderRadius:12,padding:18,marginBottom:16}}>
      <h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Daily Billing & Expiry Preview")}</h2>
      <p style={{fontSize:13,color:"#64748b"}}>{t("Preview runs at 12:05 AM Bangladesh time. It never disables a client or changes payments.")}</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:9,marginBottom:12}}>
        {([["Active PPPoE",preview.active_pppoe],["Expired",preview.expired_candidates],["Expire today",preview.expiring_today],["Expire in 3 days",preview.three_day_warning_candidates],["VIP exempt",preview.exempt_vip]] as const).map(([name,value])=><div key={name} style={{padding:12,borderRadius:9,background:"#f1f5f9"}}><small>{t(name)}</small><strong style={{display:"block",fontSize:23}}>{value}</strong></div>)}
      </div>
      <Link to="/billing/daily-operations" style={{color:"#1466a3",fontWeight:700}}>{t("Open full expiry preview →")}</Link>
    </section>
    <section style={{background:"#fff",border:"1px solid #dce6ed",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Automatic PPPoE OFF")}</h2>
      <p style={{fontSize:13,color:"#64748b"}}>{t("Only active, non-VIP PPPoE clients with active billing and an expired date after the grace period are candidates. Existing manual ON/OFF overrides are preserved. Router Agent acknowledgement is required to confirm a successful OFF. Invoice history is unchanged.")}</p>
      <fetcher.Form method="post" onSubmit={save} style={{display:"grid",gap:16,maxWidth:520}}>
        <div><label htmlFor="auto-off-enabled" style={field}>{t("Auto OFF")}</label>
          <select id="auto-off-enabled" value={enabled?"on":"off"} onChange={e=>{setEnabled(e.target.value==="on");setConfirmed(false);}} style={input}>
            <option value="off">{t("OFF — Disabled")}</option><option value="on">{t("ON — Enabled")}</option>
          </select>
        </div>
        <div><label htmlFor="auto-off-time" style={field}>{t("Daily OFF time · Asia/Dhaka")}</label>
          <select id="auto-off-time" value={time} onChange={e=>setTime(e.target.value)} style={input}>
            {Array.from({length:288},(_,i)=>{const value=`${String(Math.floor(i/12)).padStart(2,"0")}:${String(i%12*5).padStart(2,"0")}`;return <option key={value} value={value}>{value}</option>;})}
          </select>
        </div>
        <div><label htmlFor="auto-off-grace" style={field}>{t("Grace period · days (0–90)")}</label>
          <input id="auto-off-grace" type="number" min={0} max={90} step={1} value={grace} onChange={e=>setGrace(Number(e.target.value))} style={input}/>
        </div>
        {enabled&&<label style={{display:"flex",gap:8,alignItems:"flex-start",fontSize:13,color:"#92400e"}}>
          <input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          {t("I authorize scheduled OFF requests for eligible PPPoE connections; payment restore and Router Agent ACK must be verified separately.")}
        </label>}
        <button type="submit" disabled={fetcher.state!=="idle"||(enabled&&!confirmed)} style={{width:"fit-content",padding:"10px 18px",border:0,borderRadius:8,background:"#12344a",color:"#fff",fontWeight:700,cursor:"pointer"}}>
          {fetcher.state==="idle"?t("Save Automatic Activity"):t("Saving…")}
        </button>
      </fetcher.Form>
      {fetcher.data&&<p role="status" style={{fontSize:13,color:fetcher.data.success?"#166534":"#b91c1c"}}>{t(fetcher.data.success?fetcher.data.message||"":fetcher.data.error||"")}</p>}
      <p style={{fontSize:12,color:"#64748b",marginTop:14}}>{t("OFF begins at the selected time, in bounded batches over up to one hour. Switching the schedule OFF stops new requests; requests already delivered to routers are not automatically restored. Existing invoices, billing cycles and the 12:05 AM read-only preview remain unchanged.")}</p>
    </section>
  </main>;
}
