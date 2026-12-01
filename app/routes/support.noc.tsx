import { data, Form, Link, useActionData, useLoaderData,useRevalidator } from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useEffect} from "react";
import {getStaffSession,hasPermission,isSameOrigin} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {assistantConfig,supportTenant,supportError,supportChannelEnabled,supportHeaders,type SupportEnv} from "../lib/support-assistant.server";
import {nocOperationCapabilities,readNocOperations,type NocCustomerCard,type NocObservation,type NocOperationsResult} from "../lib/smart-noc.server";
import {requestLanguage} from "../lib/language-preference";
import {parseTrafficTimestamp} from "../lib/traffic-graph";
import {useUiLanguage} from "../lib/use-ui-language";

async function scope(env:SupportEnv,request:Request) {
  const actor=await getStaffSession(env,request,false,{throwOnError:true});
  if(!actor)return supportError(401,"Staff login required");
  const admin=["admin","super_admin"].includes(actor.role);
  if(!admin && actor.role!=="technician" && !hasPermission(actor,"tickets.manage"))return supportError(403,"Ticket management required");
  const tenant=await supportTenant(env);
  const config=await assistantConfig(env.DB,tenant);
  const enabled=supportChannelEnabled(config,"staff");
  if(!enabled&&!admin)return supportError(404,"Unavailable");
  const unrestricted = admin && !await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first();
  return {actor,tenant,admin,config,enabled,filter:unrestricted?"1=1":STAFF_CUSTOMER_SCOPE_SQL,args:unrestricted?[]:[actor.staffId]};
}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as SupportEnv, {actor,tenant,filter,args,admin,config,enabled}=await scope(env,request);
  const search=new URL(request.url).searchParams,view=search.get("view")||"desk";
  if(!["assistant","reports","customers","diagnostics","desk"].includes(view))return supportError(400,"Unknown support view");
  const report=search.get("report")||"summary";
  if(view==="reports"&&!["summary","due","expiry"].includes(report))return supportError(400,"Unknown report");
  const query=search.get("q")||"",from=search.get("from")||"",to=search.get("to")||"";
  const id=Number(search.get("customer"));
  if(search.has("customer")&&(!Number.isSafeInteger(id)||id<=0))return supportError(400,"Invalid conversation");
  const capabilities=nocOperationCapabilities(actor,config);
  let operations:NocOperationsResult|null=null;
  if(enabled&&view!=="desk"&&(view!=="assistant"||query.trim())){
    operations=await readNocOperations(env,actor,{
      view:view==="reports"?report:view==="customers"?"customers":view==="diagnostics"?"diagnosis":undefined,
      query,from,to,customerId:search.has("customerId")?Number(search.get("customerId")):undefined,
      language:requestLanguage(request.headers.get("Cookie"))
    });
  }
  const common={id,admin,enabled,view,report,query,from,to,capabilities,operations};
  if(!enabled||view!=="desk")return data({...common,chats:[],tickets:[],messages:[],revisions:[],revisionsTruncated:false},{headers:supportHeaders});
  const [chats,tickets]=await Promise.all([
    env.DB.prepare(`SELECT c.id,c.name,max(m.created_at) AS latest FROM support_assistant_messages m JOIN customers c ON c.id=m.customer_id
      WHERE m.tenant_id=? AND c.archived_at IS NULL AND ${filter} GROUP BY c.id,c.name ORDER BY latest DESC,c.id LIMIT 75`).bind(tenant,...args).all<{id:number;name:string;latest:string}>(),
    env.DB.prepare(`SELECT DISTINCT t.id,t.subject,t.ticket_number,t.status,t.assigned_to,c.name FROM tickets t JOIN customers c ON c.id=t.customer_id
      JOIN support_assistant_requests req ON req.ticket_id=t.id AND req.tenant_id=? WHERE c.archived_at IS NULL AND ${filter} AND t.status IN ('open','pending','in_progress')
      ORDER BY t.id DESC LIMIT 100`).bind(tenant,...args).all<{id:number;subject:string;ticket_number:string;status:string;assigned_to:number|null;name:string}>()
  ]);
  const messages=id>0?await env.DB.prepare(`SELECT m.sender,m.request_id,m.original_message,m.flagged,m.created_at,r.id AS revision,r.body AS edited_message FROM support_assistant_messages m
    LEFT JOIN support_assistant_revisions r ON m.sender='customer' AND r.id=(SELECT max(rev.id) FROM support_assistant_revisions rev
      WHERE rev.tenant_id=m.tenant_id AND rev.customer_id=m.customer_id AND rev.request_id=m.request_id)
    JOIN customers c ON c.id=m.customer_id WHERE m.tenant_id=? AND c.id=? AND c.archived_at IS NULL AND ${filter} ORDER BY m.rowid DESC LIMIT 50`)
    .bind(tenant,id,...args).all<{sender:string;request_id:string;original_message:string;flagged:number;created_at:string;revision:number|null;edited_message:string|null}>():{results:[]};
  const originals=messages.results.filter(m=>m.sender==="customer").map(m=>m.request_id);
  const revisions=originals.length?await env.DB.prepare(`SELECT r.id,r.request_id,r.body,r.created_at FROM support_assistant_revisions r
    JOIN customers c ON c.id=r.customer_id WHERE r.tenant_id=? AND c.id=? AND c.archived_at IS NULL AND ${filter}
    AND r.request_id IN (${originals.map(()=>"?").join(",")}) ORDER BY r.id DESC LIMIT 1001`)
    .bind(tenant,id,...args,...originals).all<{id:number;request_id:string;body:string|null;created_at:string}>():{results:[]};
  return data({...common,chats:chats.results,tickets:tickets.results,messages:messages.results.reverse(),
    revisions:revisions.results.slice(0,1000).reverse(),revisionsTruncated:revisions.results.length>1000},{headers:supportHeaders});
}
export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as SupportEnv;
  if(request.method!=="POST"||!isSameOrigin(request))return supportError(403,"Invalid request");
  const {actor,tenant,filter,args,admin,enabled}=await scope(env,request);
  if(!enabled)return supportError(404,"Unavailable");
  const f=await request.formData(),op=f.get("op"),id=Number(f.get("id"));
  if(!Number.isSafeInteger(id)||id<=0)return supportError(400,"Invalid selection");
  if(op==="claim"||op==="close"){
    const claim=op==="claim",status=claim?"in_progress":"closed";
    const result=await env.DB.prepare(`UPDATE tickets SET status=?,assigned_to=coalesce(assigned_to,?),updated_at=datetime('now'),
      resolved_at=CASE WHEN ?='closed' THEN datetime('now') ELSE NULL END
      WHERE id=? AND status IN ('open','pending','in_progress') AND (assigned_to IS NULL OR assigned_to=? OR ?=1)
      AND EXISTS(SELECT 1 FROM support_assistant_requests req JOIN customers c ON c.id=req.customer_id
        WHERE req.ticket_id=tickets.id AND tickets.customer_id=c.id AND req.tenant_id=? AND c.archived_at IS NULL AND ${filter})`)
      .bind(status,actor.staffId,status,id,actor.staffId,admin&&!claim?1:0,tenant,...args).run();
    if(!result.meta.changes)return supportError(409,"Ticket is unavailable or already claimed");
  }else{
    const customer=await env.DB.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND ${filter} AND EXISTS(SELECT 1 FROM support_assistant_messages m WHERE m.tenant_id=? AND m.customer_id=c.id)`)
      .bind(id,...args,tenant).first();
    if(!customer)return supportError(404,"Conversation unavailable");
    if(op==="takeover"||op==="release"){
      const current=op==="takeover"?actor.staffId:null;
      const result=await env.DB.prepare("INSERT INTO support_assistant_conversations(tenant_id,customer_id,operator_id) VALUES(?,?,?) ON CONFLICT(tenant_id,customer_id) DO UPDATE SET operator_id=excluded.operator_id WHERE operator_id IS NULL OR operator_id=? OR ?=1")
        .bind(tenant,id,current,actor.staffId,admin?1:0).run();
      if(!result.meta.changes)return supportError(409,"Another staff member owns this chat");
    }else if(op==="reply"){
      const body=String(f.get("message")??"").trim();
      if(!body||body.length>1600)return supportError(400,"Enter a reply under 1600 characters");
      const result=await env.DB.prepare("INSERT INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,staff_id,original_message,ip_address) SELECT ?,?,?,'staff',?,?,? WHERE EXISTS(SELECT 1 FROM support_assistant_conversations WHERE tenant_id=? AND customer_id=? AND operator_id=?)")
        .bind(tenant,id,crypto.randomUUID(),actor.staffId,body,request.headers.get("CF-Connecting-IP"),tenant,id,actor.staffId).run();
      if(!result.meta.changes)return supportError(409,"Take over the chat before replying");
    }else return supportError(400,"Unknown operation");
  }
  return data({ok:true},{headers:supportHeaders});
}

export default function SupportNoc(){
  const d=useLoaderData<typeof loader>(),actionResult=useActionData<typeof action>();
  const {language}=useUiLanguage(),bn=language==="bn",r=useRevalidator(),op=d.operations;
  const text=(en:string,bengali:string)=>bn?bengali:en;
  useEffect(()=>{
    if(d.view!=="desk"||!d.enabled)return;
    const timer=setInterval(()=>{if(!document.hidden&&r.state==="idle")void r.revalidate()},30000);
    return()=>clearInterval(timer);
  },[r,d.view,d.enabled]);
  const count=(value:number)=>new Intl.NumberFormat(bn?"bn-BD":"en-US").format(value);
  const amount=(value:number|null)=>value===null?text("Unavailable","তথ্য নেই"):
    new Intl.NumberFormat(bn?"bn-BD":"en-US",op?.currency?{style:"currency",currency:op.currency,maximumFractionDigits:2}:{maximumFractionDigits:2}).format(value);
  const time=(value:string|null)=>{
    if(value&&/^\d{4}-\d{2}-\d{2}$/.test(value))return value;
    const timestamp=parseTrafficTimestamp(value);
    return Number.isFinite(timestamp)?new Intl.DateTimeFormat(bn?"bn-BD":"en-GB",{dateStyle:"medium",timeStyle:"short",timeZone:op?.timeZone||"UTC"}).format(timestamp):text("Not observed","তথ্য পাওয়া যায়নি");
  };
  const href=(view:string,extra:Record<string,string>={})=>"/support/noc?"+new URLSearchParams({view,...extra});
  const choiceHref=(view:string)=>href(view==="summary"||view==="due"||view==="expiry"?"reports":view==="diagnosis"?"diagnostics":"customers",
    view==="summary"||view==="due"||view==="expiry"?{report:view}:{});
  const actions=(id:number,buttons:[string,string][]) => <Form method="post" className="support-pills"><input type="hidden" name="id" value={id}/>{buttons.map(([value,label])=><button key={value} name="op" value={value} data-menu-key={"noc.desk."+value}>{label}</button>)}</Form>;
  const tabs=[
    {view:"assistant",label:text("Assistant","সহকারী"),show:d.enabled},
    {view:"reports",label:text("Reports","রিপোর্ট"),show:d.capabilities.summary},
    {view:"customers",label:text("Customer Lookup","গ্রাহক খুঁজুন"),show:d.capabilities.customers},
    {view:"diagnostics",label:text("Diagnostics","সংযোগ পরীক্ষা"),show:d.capabilities.diagnosis},
    {view:"desk",label:text("Live Chat & NOC","লাইভ চ্যাট ও NOC"),show:d.enabled}
  ];
  const cards=(customers:NocCustomerCard[])=> <div className="noc-customer-grid">{customers.map(c=><article className="noc-customer-card" key={c.id} data-ui-control="noc.customer.card">
    <header><div><p className="noc-eyebrow">{c.code||text("Customer","গ্রাহক")}</p><h3>{c.name}</h3></div><span className="noc-status-pill">{c.status||text("Unknown","অজানা")}</span></header>
    <dl className="noc-customer-facts"><div><dt>PPPoE</dt><dd>{c.username||"—"}</dd></div><div><dt>{text("Package","প্যাকেজ")}</dt><dd>{c.packageName||"—"}</dd></div>
      <div><dt>{text("Expiry","মেয়াদ")}</dt><dd>{c.expiry||"—"}</dd></div><div><dt>VIP</dt><dd>{c.isVip?text("Yes","হ্যাঁ"):text("No","না")}</dd></div>
      {d.capabilities.billing&&<><div><dt>{text("Monthly bill","মাসিক বিল")}</dt><dd>{amount(c.monthlyBill)}</dd></div><div><dt>{text("Outstanding","বকেয়া")}</dt><dd>{amount(c.due)}</dd></div><div><dt>{text("Grace until","গ্রেসের মেয়াদ")}</dt><dd>{c.graceUntil||"—"}</dd></div></>}
      {d.capabilities.payments&&<div><dt>{text("Last payment","সর্বশেষ পেমেন্ট")}</dt><dd>{c.lastPaymentAt?time(c.lastPaymentAt):"—"}</dd></div>}
    </dl><footer><Link to={"/customers/"+c.id} className="noc-secondary">{text("Open customer","গ্রাহকের প্রোফাইল")}</Link>
      {d.capabilities.diagnosis&&<Link to={href("diagnostics",{customerId:String(c.id)})} className="noc-secondary">{text("Check connection","সংযোগ পরীক্ষা")}</Link>}</footer>
  </article>)}</div>;
  const observation=(label:string,value:NocObservation|null,rx?:number|null,pon?:string|null)=>value&&<article className="noc-evidence-card" data-ui-control="noc.diagnostic.evidence">
    <header><h3>{label}</h3><span className="noc-status-pill" data-state={value.freshness==="fresh"?value.state:"unknown"}>{value.state}</span></header>
    <dl className="noc-customer-facts"><div><dt>{text("Evidence","তথ্যের অবস্থা")}</dt><dd>{value.freshness==="fresh"?text("Fresh","সাম্প্রতিক"):value.freshness==="stale"?text("Stale — check again","পুরোনো — আবার পরীক্ষা করুন"):value.freshness==="future"?text("Clock mismatch","সময়ের অসঙ্গতি"):text("Missing","তথ্য নেই")}</dd></div>
      <div><dt>{text("Last observed","সর্বশেষ তথ্য")}</dt><dd>{time(value.lastSeenAt)}</dd></div>
      {value.source&&<div><dt>{text("Source","তথ্যের উৎস")}</dt><dd>{value.source}</dd></div>}
      {value.ageSeconds!==null&&value.ageSeconds>=0&&<div><dt>{text("Age at report time","রিপোর্টের সময় তথ্যের বয়স")}</dt><dd>{count(value.ageSeconds)} {text("seconds","সেকেন্ড")}</dd></div>}
      {value.freshness!=="fresh"&&value.observedState&&<div><dt>{text("Previous reading","আগের তথ্য")}</dt><dd>{value.observedState}</dd></div>}
      {rx!==undefined&&<div><dt>Rx</dt><dd>{rx===null?text("No fresh reading","সাম্প্রতিক তথ্য নেই"):rx+" dBm"}</dd></div>}
      {pon&&<div><dt>PON</dt><dd>{pon}</dd></div>}
    </dl>
  </article>;
  return <main className="support-workspace noc-workspace" data-ui-control="noc.workspace">
    <header className="noc-workspace-heading"><div><p className="noc-eyebrow">{text("Support operations","সাপোর্ট পরিচালনা")}</p><h1>Smart NOC &amp; Support</h1><p className="noc-help">{text("Reports, customer care and network evidence in one workspace.","রিপোর্ট, গ্রাহকসেবা ও নেটওয়ার্কের তথ্য—সব এক জায়গায়।")}</p></div>
      <span className="noc-status-pill" data-state={d.enabled?"online":"off"}>{d.enabled?text("Assistant enabled","সহকারী চালু"):text("Assistant paused","সহকারী বন্ধ")}</span></header>
    <nav className="noc-tabs" aria-label={text("Smart NOC sections","Smart NOC বিভাগ")}>{tabs.filter(t=>t.show).map(t=><Link key={t.view} to={href(t.view)} aria-current={d.view===t.view?"page":undefined} data-ui-control={"noc.nav."+t.view} data-menu-key={"noc.nav."+t.view}>{t.label}</Link>)}
      {d.admin&&<Link to="/support" data-ui-control="noc.nav.tickets" data-menu-key="noc.nav.tickets">{text("Tickets","টিকিট")}</Link>}
      {d.admin&&<Link to="/settings/network-connectors" data-ui-control="noc.nav.controls" data-menu-key="noc.nav.controls">{text("Settings & Controls","সেটিংস ও নিয়ন্ত্রণ")}</Link>}
    </nav>
    {!d.enabled?<section className="noc-empty" data-ui-control="noc.paused"><h2>{text("Manage your assistant here","এখান থেকেই সহকারী নিয়ন্ত্রণ করুন")}</h2><p>{text("The staff assistant is currently off. Open Settings & Controls to review the master switch and staff access.","স্টাফ সহকারী এখন বন্ধ আছে। সেটিংস ও নিয়ন্ত্রণ থেকে মূল সুইচ এবং স্টাফ অ্যাক্সেস চালু করতে পারবেন।")}</p><Link className="noc-primary-link" to="/settings/network-connectors">{text("Open Settings & Controls","সেটিংস ও নিয়ন্ত্রণ খুলুন")}</Link></section>:
    <>
      {d.view==="assistant"&&<section className="noc-assistant-panel" data-ui-control="noc.assistant"><div className="noc-section-heading"><div><h2>{text("What would you like to check?","কী জানতে চান?")}</h2><p className="noc-help">{text("Ask for a summary, a due list, or a customer by code.","সারসংক্ষেপ, বকেয়ার তালিকা বা Customer Code দিয়ে গ্রাহকের তথ্য দেখুন।")}</p></div></div>
        <Form method="get" className="noc-search-form"><input type="hidden" name="view" value="assistant"/><label htmlFor="noc-question">{text("Your question","আপনার প্রশ্ন")}</label><div className="noc-search-row"><input id="noc-question" name="q" defaultValue={d.query} key={d.query} maxLength={160} required placeholder={text("Try: customer JOS-1024","উদাহরণ: গ্রাহক JOS-1024")} data-ui-control="noc.assistant.query"/><button type="submit" data-menu-key="noc.assistant.submit">{text("Show answer","দেখুন")}</button></div></Form>
        <div className="noc-quick-actions">{d.capabilities.summary&&<Link to={href("assistant",{q:"summary"})}>{text("Summary report","সারসংক্ষেপ রিপোর্ট")}</Link>}{d.capabilities.customers&&<Link to={href("customers")}>{text("Find a customer","গ্রাহক খুঁজুন")}</Link>}{d.capabilities.due&&<Link to={href("assistant",{q:"due"})}>{text("Show due invoices","বকেয়ার তালিকা")}</Link>}{d.capabilities.diagnosis&&<Link to={href("diagnostics")}>{text("Check a connection","সংযোগ পরীক্ষা")}</Link>}</div>
      </section>}
      {d.view==="reports"&&<section className="noc-query-panel" data-ui-control="noc.reports.filters"><h2>{text("Reports","রিপোর্ট")}</h2><Form method="get" className="noc-report-form"><input type="hidden" name="view" value="reports"/><label>{text("Report","রিপোর্টের ধরন")}<select name="report" defaultValue={d.report} key={d.report}><option value="summary">{text("Summary","সারসংক্ষেপ")}</option>{d.capabilities.due&&<option value="due">{text("Current outstanding balances","বর্তমান বকেয়া")}</option>}{d.capabilities.expiry&&<option value="expiry">{text("Expiring active customers","সক্রিয় গ্রাহকের মেয়াদ")}</option>}</select></label>
        <label>{text("From","শুরু")}<input type="date" name="from" defaultValue={d.from||op?.period?.from||""} key={"from"+(d.from||op?.period?.from)} data-ui-control="noc.reports.from"/></label><label>{text("To","শেষ")}<input type="date" name="to" defaultValue={d.to||op?.period?.to||""} key={"to"+(d.to||op?.period?.to)} data-ui-control="noc.reports.to"/></label><button type="submit" data-menu-key="noc.reports.submit">{text("Run report","রিপোর্ট দেখুন")}</button></Form>
        <p className="noc-help">{text("The date range applies to invoicing, collections and expiry. Outstanding balances include all current unpaid invoices.","তারিখের সীমা ইস্যু করা বিল, আদায় ও মেয়াদের তালিকায় প্রযোজ্য। বকেয়ার হিসাবে সব বর্তমান অপরিশোধিত বিল থাকবে।")}</p></section>}
      {(d.view==="customers"||d.view==="diagnostics")&&<section className="noc-query-panel" data-ui-control={"noc."+d.view+".search"}><h2>{d.view==="customers"?text("Customer Lookup","গ্রাহক খুঁজুন"):text("Connection Diagnostics","সংযোগ পরীক্ষা")}</h2><Form method="get" className="noc-search-form"><input type="hidden" name="view" value={d.view}/><label htmlFor="noc-customer-search">{text("Customer Code, PPPoE username or name","Customer Code, PPPoE Username অথবা নাম")}</label><div className="noc-search-row"><input id="noc-customer-search" name="q" type="search" defaultValue={d.query} key={d.query} minLength={2} maxLength={160} required placeholder={text("Search within your assigned customers","আপনার অনুমোদিত গ্রাহকদের মধ্যে খুঁজুন")}/><button type="submit" data-menu-key="noc.customers.search">{text("Search","খুঁজুন")}</button></div></Form></section>}
      {op&&<section className="noc-results" aria-label={text("Results","ফলাফল")} data-ui-control="noc.results">
        <div className="noc-result-context"><span>{op.scope==="assigned"?text("Your assigned Branch / POP","আপনার অনুমোদিত Branch / POP"):text("This installation","এই প্রতিষ্ঠানের তথ্য")}</span><span>{text("Checked","দেখা হয়েছে")}: {time(op.generatedAt)} · {op.timeZone||"UTC"}</span></div>
        {op.period&&(op.view==="summary"||op.view==="expiry")&&<p className="noc-help">{text("Report period","রিপোর্টের সময়সীমা")}: <b>{op.period.from}</b> → <b>{op.period.to}</b></p>}
        {op.notice&&<p className="noc-notice" role="status">{op.notice}</p>}
        {!op.currency&&(d.capabilities.billing||d.capabilities.payments)&&<p className="noc-help">{text("Currency is not configured; amounts are shown without a currency symbol.","মুদ্রা নির্ধারিত নেই; টাকার অঙ্কের সঙ্গে মুদ্রার প্রতীক দেখানো হচ্ছে না।")}</p>}
        {op.view==="help"&&<div className="noc-quick-actions">{op.choices.map(c=><Link key={c.view} to={choiceHref(c.view)}>{c.label}</Link>)}</div>}
        {op.summary&&<><div className="noc-stat-grid" data-ui-control="noc.reports.summary">{[
          {key:"customers",label:text("Total customers","মোট গ্রাহক"),value:op.summary.customerCount,help:text("Unarchived customer records","আর্কাইভ ছাড়া গ্রাহক")},
          {key:"active",label:text("Active customers","সক্রিয় গ্রাহক"),value:op.summary.activeCustomers,help:text("Account status is active","অ্যাকাউন্টের অবস্থা সক্রিয়")},
          {key:"online",label:text("Reported online","সর্বশেষ তথ্যে অনলাইন"),value:op.summary.onlineCustomers,help:text("Fresh connection observations","সাম্প্রতিক সংযোগের তথ্য")},
          {key:"unknown",label:text("Connection unverified","সংযোগের তথ্য অনিশ্চিত"),value:op.summary.unknownConnectionCustomers,help:text("Missing or older observations","অনুপস্থিত বা পুরোনো তথ্য")}
        ].filter(card=>card.value!==null).map(card=><article key={card.key} className="noc-stat" data-ui-control={"noc.report."+card.key}><h3>{card.label}</h3><strong>{count(card.value!)}</strong><p>{card.help}</p></article>)}</div>
        <div className="noc-stat-grid noc-financial-grid">{[
          {key:"invoiced",label:text("Invoiced","ইস্যু করা বিল"),value:op.summary.invoiced,show:d.capabilities.billing,help:text("Bills issued in this period","নির্বাচিত সময়ে ইস্যু করা বিল")},
          {key:"collected",label:text("Collected","আদায়"),value:op.summary.collected,show:d.capabilities.payments,help:text("Completed payments, including advances","অগ্রিমসহ সম্পন্ন পেমেন্ট")},
          {key:"outstanding",label:text("Current outstanding","বর্তমান বকেয়া"),value:op.summary.outstanding,show:d.capabilities.billing,help:text("All current unpaid balances","সব বর্তমান অপরিশোধিত বিল")}
        ].filter(card=>card.show).map(card=><article key={card.key} className="noc-stat" data-ui-control={"noc.report."+card.key}><h3>{card.label}</h3><strong>{amount(card.value)}</strong><p>{card.help}</p></article>)}</div>
        {op.summary.unpaidInvoices!==null&&<p className="noc-help">{text("Invoices with a remaining balance","বকেয়া থাকা বিলের সংখ্যা")}: {count(op.summary.unpaidInvoices)}</p>}
        <div className="noc-quick-actions">{d.capabilities.due&&<Link to={choiceHref("due")}>{text("View due list","বকেয়ার তালিকা দেখুন")}</Link>}{d.capabilities.expiry&&<Link to={choiceHref("expiry")}>{text("View expiry list","মেয়াদের তালিকা দেখুন")}</Link>}</div></>}
        {(op.customers||op.worklist)&&!op.diagnosis&&<><h2>{op.view==="due"?text("Current outstanding balances","বর্তমান বকেয়ার তালিকা"):op.view==="expiry"?text("Expiring active customers","সক্রিয় গ্রাহকের মেয়াদের তালিকা"):text("Matching customers","খুঁজে পাওয়া গ্রাহক")}</h2>{cards(op.customers||op.worklist||[])}
          {(op.customers||op.worklist)?.length===0&&!op.notice&&<p className="noc-empty">{text("No customers match this selection in your scope.","আপনার অনুমোদিত এলাকার মধ্যে এই শর্তে কোনো গ্রাহক পাওয়া যায়নি।")}</p>}
        </>}
        {op.truncated&&<p className="noc-notice">{op.view==="due"?text("The highest outstanding balances are shown first. More customers have balances; the list limit is managed in Settings & Controls.","সর্বোচ্চ বকেয়া আগে দেখানো হয়েছে। আরও গ্রাহকের বকেয়া আছে; তালিকার সীমা সেটিংস ও নিয়ন্ত্রণ থেকে বদলানো যাবে।"):text("More results exist. Narrow the search or date range; the displayed list is limited by Settings & Controls.","আরও ফলাফল আছে। খোঁজার তথ্য বা তারিখের সীমা ছোট করুন; তালিকার সীমা সেটিংস ও নিয়ন্ত্রণে নির্ধারিত।")}</p>}
        {op.diagnosis&&<><h2>{text("Evidence for","সংযোগের তথ্য")}: {op.diagnosis.customer.name}</h2>{cards([op.diagnosis.customer])}<div className="noc-evidence-grid">{observation(text("Connection status","সংযোগের অবস্থা"),op.diagnosis.pppoe)}{observation("ONU / Optical",op.diagnosis.onu,op.diagnosis.onu?.rxDbm,op.diagnosis.onu?.pon)}</div>
          <section className="noc-evidence-notes"><h3>{text("Observed facts","পাওয়া তথ্য")}</h3><ul>{op.diagnosis.observed.map((line,i)=><li key={i}>{line}</li>)}</ul><h3>{text("Checks to consider","যেসব পরীক্ষা প্রয়োজন হতে পারে")}</h3>{op.diagnosis.possibleCauses.length?<ul>{op.diagnosis.possibleCauses.map((line,i)=><li key={i}>{line}</li>)}</ul>:<p>{text("These observations do not identify a specific fault. Review fresh readings and the customer's reported issue.","এই তথ্য থেকে নির্দিষ্ট ত্রুটি নিশ্চিত হয়নি। সাম্প্রতিক তথ্য ও গ্রাহকের অভিযোগ মিলিয়ে দেখুন।")}</p>}</section>
        </>}
      </section>}
      {d.view==="desk"&&<section className="noc-desk" data-ui-control="noc.desk">
        {actionResult?.ok&&<p className="noc-feedback" role="status">{text("Updated successfully.","পরিবর্তন সংরক্ষিত হয়েছে।")}</p>}
        <div className="noc-section-heading"><h2>{text("Technician queue","টেকনিশিয়ানের টিকিট")}</h2><button type="button" className="noc-secondary" data-menu-key="noc.desk.refresh" disabled={r.state!=="idle"} onClick={()=>void r.revalidate()}>{text("Refresh","নতুন তথ্য দেখুন")}</button></div>
        <div className="noc-ticket-grid">{d.tickets.map(t=><article className="noc-customer-card" key={t.id}><p className="noc-eyebrow">{t.ticket_number}</p><h3>{t.subject}</h3><p>{t.name} · {t.status}</p>{actions(t.id,[["claim",text("Take / Claim","দায়িত্ব নিন")],["close",text("Close","বন্ধ করুন")]])}</article>)}</div>
        {!d.tickets.length&&<p className="noc-empty">{text("No open assistant tickets in your assigned scope.","আপনার অনুমোদিত এলাকায় সহকারীর কোনো খোলা টিকিট নেই।")}</p>}
        <h2>{text("Conversations","কথোপকথন")}</h2><div className="noc-quick-actions">{d.chats.map(c=><Link key={c.id} to={href("desk",{customer:String(c.id)})} aria-current={d.id===c.id?"page":undefined}>{c.name}</Link>)}</div>
        {!d.chats.length&&<p className="noc-empty">{text("Customer conversations will appear here.","গ্রাহকের কথোপকথন এখানে দেখা যাবে।")}</p>}
        {d.messages.length>0&&<section className="noc-conversation">{actions(d.id,[["takeover",text("Take Over Chat","চ্যাটের দায়িত্ব নিন")],["release",text("Return to assistant","সহকারীর কাছে ফেরত দিন")]])}<ol className="support-chat">{d.messages.map(m=><li key={m.request_id+m.sender} data-sender={m.sender}><b>{m.sender} {m.flagged?"· "+text("Flagged / Abusive","আপত্তিকর হিসেবে চিহ্নিত"):""}</b><p>{m.revision?m.edited_message??text("Message removed","বার্তা সরানো হয়েছে"):m.original_message}</p>{!!m.revision&&<details><summary>{text("Edited — view original","সম্পাদিত — মূল দেখুন")}</summary><p>{m.original_message}</p><h4>{text("Edit / removal history","এডিট ও সরানোর ইতিহাস")}</h4><ol className="noc-revisions">{d.revisions.filter(revision=>revision.request_id===m.request_id).map(revision=><li key={revision.id}><b>{revision.body===null?text("Removed from customer view","গ্রাহকের চ্যাট থেকে সরানো"):text("Edited","সম্পাদিত")}</b>{revision.body!==null&&<p>{revision.body}</p>}<small>{time(revision.created_at)} · UTC</small></li>)}</ol>{d.revisionsTruncated&&<p className="noc-help">{text("Only the latest 1,000 revisions for visible messages are shown.","দেখানো মেসেজগুলোর সর্বশেষ ১,০০০টি পরিবর্তন দেখানো হচ্ছে।")}</p>}</details>}<small>{time(m.created_at)} · UTC</small></li>)}</ol><Form method="post"><input type="hidden" name="id" value={d.id}/><label>{text("Reply","উত্তর")}<textarea name="message" required maxLength={1600}/></label><button name="op" value="reply" data-menu-key="noc.desk.reply">{text("Send reply","পাঠান")}</button></Form></section>}
      </section>}
    </>}
  </main>;
}
