import {useEffect,useState} from "react";
import type {loader as rootLoader} from "../root";
import {createPortal} from "react-dom";
import {data,Link,useFetcher,useLoaderData,useRouteLoaderData,useNavigate,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {centerAccess,changeCenter,history,profiles,testHeaders,type Reply} from "../lib/test-center.server";
import {checkNames,notes,type Check,type Entry,type Mode} from "../lib/test-center";
import {useUiLanguage} from "../lib/use-ui-language";
import {useSettingsMenu} from "../components/SettingsWorkspaceNav";
import "../components/test-center.css";

export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env;
  const c=await centerAccess(env,request);
  const params=new URL(request.url).searchParams;
  const target=c.targets.find(t=>t.id===params.get("target"))??
    (params.get("group")==="payments"?c.targets.find(t=>t.gateway):c.targets.find(t=>!t.gateway))??c.targets[0];
  const mode:Mode=target.gateway&&c.canLive&&params.get("mode")==="live"?"live":"sandbox";
  const cursor=Number(params.get("before"));
  const before=Number.isSafeInteger(cursor)&&cursor>0?cursor:0;
  const page=await history(env,c,target.id,mode,before);
  const saved=target.gateway&&target.id!=="bkash"?
    await profiles(env,c).then(list=>list.filter(p=>p.provider===target.id&&p.mode===mode)).catch(()=>null):[];
  return data({target,mode,targets:c.targets,canLive:c.canLive,saved,page,before},{headers:testHeaders});
}
export async function action({context,request}:ActionFunctionArgs){
  try{return data<Reply>(await changeCenter(context.cloudflare.env,request),{headers:testHeaders});}
  catch(error){
    const known=error instanceof Response;
    const message=known&&error.status<500?(await error.text()).slice(0,200):"Result not confirmed. Check history before trying again.";
    return data<Reply>({message},{headers:testHeaders,status:known?error.status:503});
  }
}
const url=(id:string,mode:Mode="sandbox",before=0)=>"/settings/test-center?target="+encodeURIComponent(id)+"&mode="+mode+(before?"&before="+before:"");
const caseHints:Record<string,string>={
  "Successful payment":"Verify the provider result, settlement and approved receipt.",
  "Duplicate check":"bKash UAT: same wallet and amount, two different approved invoices within two minutes. Never repay a pending invoice.",
  "Insufficient balance":"Use a test invoice above the available test wallet balance.",
  "Incorrect OTP":"Observe the provider response. Never record an OTP or PIN.",
  "Cancellation":"Cancellation alone does not authorize retry. Review the original order.",
  "Timeout and Query":"For bKash, after 30 seconds without Execute response verify Query by payment ID. Initiated is not Completed.",
  "Reconciliation":"Compare the original bill, approved payment and ledger posting.",
  "Receipt":"Confirm the reference and the exact balance on the approved receipt.",
  "Revocation":"Verify the approval window is closed. Reconcile outstanding orders separately."
};
export default function TestCenter(){
  const d=useLoaderData<typeof loader>();
  return <Workspace key={[d.target.id,d.mode,d.before].join("/")}/>;
}
function Workspace(){
  const {target,mode,targets,canLive,saved,page,before}=useLoaderData<typeof loader>();
  const {language}=useUiLanguage(),menu=useSettingsMenu();
  const say=(bn:string,en:string)=>language==="bn"?bn:en;
  const navigate=useNavigate(),fetcher=useFetcher<typeof action>();
  const busy=fetcher.state!=="idle";
  const [customerCode,setCustomerCode]=useState(""),[invoices,setInvoices]=useState("");
  const [run,setRun]=useState(""),[profile,setProfile]=useState(""),[order,setOrder]=useState("");
  const [scenario,setScenario]=useState(target.cases[0]),[outcome,setOutcome]=useState("HOLD");
  const [selected,setSelected]=useState<string[]>([]),[report,setReport]=useState("");
  const root=useRouteLoaderData<typeof rootLoader>("root");
  const tokens:Record<string,{key:string;en:string;bn:string}>=root&&"menuTokens" in root?root.menuTokens??{}:{};
  // Only resolve menu keys against the current staff member's published navigation.
  const available=Object.entries(tokens).filter(([path,item])=>/^\/[A-Za-z0-9_/-]+$/.test(path)&&!path.includes("//")&&
    !/^\/(api|logout|login|client|downloads)(\/|$)/.test(path)&&menu.visible(path)&&/^[-a-zA-Z0-9._:]{1,120}$/.test(item.key));
  const modulePath=target.path||available.find(([,item])=>item.key===target.menuKey)?.[0];
  const [menuKey,setMenuKey]=useState("");
  const [name,setName]=useState(""),[cases,setCases]=useState(""),[notice,setNotice]=useState("");
  const [sessionOnly,setSessionOnly]=useState(false);
  const [filter,setFilter]=useState("");
  const reply=fetcher.data;
  useEffect(()=>{
    if(busy||!reply)return;
    if(reply.created){void navigate(url(reply.created));return;}
    if(reply.report)setReport(reply.report);
    if(reply.entry){setNotice(reply.entry.outcome+" · "+reply.entry.detail);setOutcome("HOLD");}
    if(reply.message)setNotice(reply.message);
  },[reply,busy,navigate]);
  function send(values:Record<string,string|boolean|number|string[]>){
    if(busy)return;
    setNotice("");setReport("");if(values.op==="run")setSelected([]);
    void fetcher.submit({...values,target:target.id,mode},{method:"post",encType:"application/json"});
  }
  function perform(check:Check){
    if(check==="connection"&&!window.confirm(target.name+" / "+mode.toUpperCase()+"\n"+say("প্রোভাইডারের সংযোগ যাচাই করবেন? টোকেন ও অডিট সংরক্ষিত হতে পারে। পেমেন্ট হবে না।","Check the provider connection? May update token and audit records. No payment.")))return;
    const session=run||crypto.randomUUID();setRun(session);
    const note=outcome==="PASS"?notes[0]:outcome==="FAIL"?notes[1]:notes[2];
    send({op:"run",run:session,check,scenario,outcome,note,profile,order:check==="evidence"?order:"",confirm:check==="connection",
      ...(check==="invoices"?{customerCode,invoices}:{})});
  }
  function choose(e:Entry){
    setReport("");setSelected(ids=>ids.includes(e.id)?ids.filter(x=>x!==e.id):[...ids,e.id]);
  }
  const shown=page.entries.filter(e=>(!sessionOnly||e.run===run)&&(!profile||!e.profile||profile===e.profile));
  const checks=target.checks.filter(k=>mode==="sandbox"?k!=="invoices":k!=="local"&&(k!=="evidence"||target.id==="bkash"));
  const needsProfile=target.id!=="bkash"&&checks.includes("connection");
  const items=targets.filter(t=>!t.path||menu.visible(t.path)).filter(t=>t.name.toLowerCase().includes(filter.toLowerCase()));
  const changeTarget=(id:string)=>{if(id!==target.id)void navigate(url(id));};
  const onShare=async()=>{
    if(!report||!window.confirm(say("শুধু এই প্রিভিউটি শেয়ার করতে চান? পরের পর্দায় প্রাপক বাছুন।","Share only this preview? Choose the recipient on the next screen.")))return;
    try{await navigator.share({title:"ERP UAT",text:report});}
    catch{setNotice(say("শেয়ার সম্পন্ন হয়নি।","Sharing did not complete."));}
  };
  function download(){
    const href=URL.createObjectURL(new Blob([report],{type:"text/plain;charset=utf-8"}));
    const a=document.createElement("a");a.href=href;a.download="ERP-UAT-"+new Date().toISOString().slice(0,10)+".txt";
    a.click();setTimeout(()=>URL.revokeObjectURL(href),10000);
  }
  function clearSelection(){setSelected([]);setReport("");setNotice("");}
  const status=busy?say("অনুরোধ চলছে…","Working…"):notice;
  return <main className="etc" data-section-key="erp-test-center">
    <div className="etc-top"><div><Link to="/settings/master">{say("মাস্টার সেটিংস","Master Settings")}</Link>
      <h1>{say("টেস্ট ও UAT রিপোর্ট","Tests & UAT reports")}</h1></div>
      <span>{say("শুধু আপনার নির্দেশে টেস্ট চলবে","Tests run only on your request")}</span></div>
    <details className="etc-panel" id="uat-add"><summary>{say("নিজের মডিউল বা টেস্ট তালিকা যোগ করুন","Add a module or a custom checklist")}</summary>
      <button type="button" onClick={()=>{setName(target.name);setCases(target.cases.join("\n"));setMenuKey(target.menuKey??available.find(([path])=>path===target.path)?.[1].key??"");}}>{say("বর্তমান তালিকা কপি ও সম্পাদনা","Copy current cases to edit as a new plan")}</button>
      <p>{say("প্রতি লাইনে একটি পরীক্ষার নাম দিন। ব্যক্তিগত তথ্য বা পাসওয়ার্ড লিখবেন না। তালিকাটি অভ্যন্তরীণ। শেয়ার করলে শুধু কেস নম্বর যাবে।","One case per line. Use no personal data or secrets. Custom labels stay internal. Shared reports use case numbers.")}</p>
      <div className="etc-line"><label>{say("ERP মেনু","ERP menu")}<select name="uat-module" value={menuKey} onChange={e=>{setMenuKey(e.target.value);const item=available.find(([,m])=>m.key===e.target.value)?.[1];if(item&&!name)setName(item[language]);}}>
        <option value="">{say("স্বতন্ত্র তালিকা","Standalone checklist")}</option>
        {available.map(([path,item])=><option key={path} value={item.key}>{item[language]}</option>)}</select></label>
      <label>{say("নাম","Title")}<input name="uat-title" maxLength={72} value={name} onChange={e=>setName(e.target.value)}/></label>
      <label>{say("কেস (১–২৪)","Cases (1–24)")}<textarea name="uat-cases" rows={3} maxLength={1752} value={cases} onChange={e=>setCases(e.target.value)}/></label>
      <button disabled={busy||!name.trim()||!cases.trim()} onClick={()=>send({op:"plan",name,menuKey,cases:cases.split("\n").map(x=>x.trim()).filter(Boolean)})}>{say("তালিকা সেভ","Save checklist")}</button></div>
    </details>
    <div className="etc-grid">
      <aside className="etc-panel">
        <label>{say("মডিউল খুঁজুন","Find a module")}<input name="uat-search" value={filter} onChange={e=>setFilter(e.target.value)} type="search"/></label>
        <nav aria-label="UAT modules">{items.map(t=><button key={t.id} data-menu-key={"uat-"+t.id} aria-pressed={target.id===t.id} disabled={busy} onClick={()=>changeTarget(t.id)}>{t.name}</button>)}</nav>
      </aside>
      <div className="etc-stack">
        <section className="etc-panel">
          <div className="etc-top"><h2>{target.name}</h2>{modulePath&&menu.visible(modulePath)&&<Link to={modulePath}>{say("মূল মডিউল খুলুন","Open module")}</Link>}</div>
          {target.gateway&&<div className="etc-line">
            <label>{say("পরীক্ষার পরিবেশ","Test environment")}<select name="uat-environment" disabled={busy} value={mode} onChange={e=>void navigate(url(target.id,e.target.value as Mode))}>
              <option value="sandbox">Sandbox</option>{canLive&&<option value="live">Production</option>}
            </select></label>
            {target.id!=="bkash"&&(needsProfile||checks.includes("local"))&&<label>{say("সেভ করা প্রোফাইল","Saved profile")}<select name="uat-profile" disabled={busy} value={profile} onChange={e=>{setProfile(e.target.value);clearSelection();setRun("");setSessionOnly(false);}}>
              <option value="">{needsProfile?"Select profile":"Module defaults"}</option>{saved?.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          </div>}
          {target.gateway&&<p>{say("এখানে পরিবেশ বাছলে পেমেন্ট চালু বা মোড পরিবর্তন হয় না। প্রকৃত চেকআউট ও অনুমতি মূল মডিউলে নিয়ন্ত্রিত।","This selection does not activate payments or change the active gateway. Manage checkout and approvals in the module.")}</p>}
          {needsProfile&&!saved?.length&&<p role="alert">{saved===null?"Profile list unavailable.":"Save a matching provider profile in the module first."}</p>}
          {target.id==="bkash"&&<div className="etc-line">
            <Link to="/payments/bkash-v2">UAT access · Query · Revoke</Link>
            <Link to="/billing/payment-settlements?tab=auto">Auto-Settled History</Link>
            <Link to="/billing/collections">Receipts</Link>
          </div>}
          {before?<Link to={url(target.id,mode)}>{say("নতুন পরীক্ষার জন্য সর্বশেষ পাতায় যান","Return to latest results to run tests")}</Link>:<>
            {checks.length===0&&<p>{say("এই মডিউলের নিজস্ব টেস্ট বা কাজটি সম্পন্ন করে নিচে পর্যবেক্ষণ লিখুন।","Use the module's own controls, then record an observation below.")}</p>}
            {checks.includes("schema")&&<p>{say("কেবল প্রয়োজনীয় টেবিল আছে কি না দেখা হবে। ডিভাইস বা ডেলিভারি যাচাই হবে না।","Checks required ERP tables only. No device or delivery check.")}</p>}
            {checks.includes("local")&&<p>{say("শুধু স্থানীয় সেটআপ যাচাই হবে। বাইরের প্রোভাইডার যাচাই হবে না।","Local configuration only. No remote verification.")}</p>}
            <div className="etc-line">{checks.filter(k=>k!=="evidence"&&k!=="invoices").map(k=>
              <button key={k} data-menu-key={"uat-check-"+k} className="etc-primary" disabled={busy||k==="connection"&&needsProfile&&!profile} onClick={()=>perform(k)}>{checkNames[k]}</button>)}</div>
            {checks.includes("invoices")&&<details><summary>{say("অনুমতি দেওয়ার আগে তিনটি বিল যাচাই","Check invoice eligibility without approval")}</summary>
              <div className="etc-line">
              <label>UAT customer code<input name="uat-client" autoComplete="off" maxLength={128} value={customerCode} onChange={e=>setCustomerCode(e.target.value)}/></label>
              <label>3 invoice IDs (comma separated)<input name="uat-invoices" maxLength={64} autoComplete="off" value={invoices} onChange={e=>setInvoices(e.target.value)}/></label>
              <button disabled={busy||!customerCode.trim()||!invoices.trim()} onClick={()=>perform("invoices")}>{checkNames.invoices}</button>
              </div><p>{say("২৪ ঘণ্টার অনুমতি চালু হবে না। রিপোর্টে কোড বা বিল নম্বর থাকবে না।","Does not grant access. Codes and IDs stay out of reports.")}</p></details>}
            {checks.includes("evidence")&&<div className="etc-line"><label>{target.id==="bkash"?"Merchant invoice number":"Sandbox order ID"}<input name="uat-order" autoComplete="off" maxLength={128} value={order} onChange={e=>setOrder(e.target.value)}/></label>
              <button disabled={busy||!order.trim()} onClick={()=>perform("evidence")}>{say("আগের হিসাব মিলিয়ে দেখুন","Review saved posting")}</button></div>}
          </>}
        </section>
        {!before&&<section className="etc-panel">
          <div className="etc-top"><h2>{say("নিজের পর্যবেক্ষণ","Operator observation")}</h2>
            <button disabled={busy} onClick={()=>{clearSelection();setRun(crypto.randomUUID());setSessionOnly(false);setOrder("");setInvoices("");setCustomerCode("");setOutcome("HOLD");}}>{say("নতুন সেশন","New session")}</button></div>
          <p>{say("এটি সরাসরি প্রোভাইডারের প্রমাণ নয়।","Manual results are labeled separately from automated checks.")} {run&&" · "+run.slice(0,8)}</p>
          <div className="etc-line">
            <label>{say("কেস","Case")}<select name="uat-case" value={scenario} onChange={e=>{setScenario(e.target.value);setOutcome("HOLD");}}>{target.cases.map(k=><option key={k}>{k}</option>)}</select></label>
            <label>{say("ফল","Outcome")}<select name="uat-outcome" value={outcome} onChange={e=>setOutcome(e.target.value)}>{["HOLD","PASS","FAIL"].map(k=><option key={k}>{k}</option>)}</select></label>
            <button disabled={busy} onClick={()=>perform("manual")}>{say("ফল লিখুন","Record result")}</button>
          </div>
          {target.gateway&&caseHints[scenario]&&(target.id==="bkash"||!["Duplicate check","Timeout and Query"].includes(scenario))&&<p>{caseHints[scenario]}</p>}
        </section>}
        <div className="etc-notice" role="status">{status}</div>
        <section className="etc-panel">
          <div className="etc-top"><h2>{say("ফলাফলের ইতিহাস","Results history")}</h2>
            {run&&<label><input name="uat-current" type="checkbox" checked={sessionOnly} onChange={e=>{setSessionOnly(e.target.checked);clearSelection();}}/> {say("এই সেশন","This session")}</label>}</div>
          <p>{say("শেয়ার করার জন্য একই পাতার ফল বেছে নিন। প্রোফাইল, অর্ডার ও ব্যক্তিগত তথ্য রিপোর্টে থাকবে না।","Select results on this page. Profile names, order references and personal data are excluded from exports.")}</p>
          <div className="etc-line"><button disabled={busy||!shown.length} onClick={()=>{setReport("");setSelected(shown.map(e=>e.id));}}>{say("সব নির্বাচন","Select shown")}</button>
          <button disabled={busy||!selected.length} onClick={clearSelection}>{say("নির্বাচন বাতিল","Clear selection")}</button>
          <button className="etc-primary" disabled={busy||!selected.length} onClick={()=>send({op:"preview",ids:selected,before})}>{say("রিপোর্ট দেখুন","Preview report")} ({selected.length})</button></div>
          {!shown.length&&<p>{say("এখনও কোনো ফল নেই।","No results recorded.")}</p>}
          {shown.map(e=><label className="etc-event" key={e.id}>
            <input type="checkbox" disabled={busy} checked={selected.includes(e.id)} onChange={()=>choose(e)} aria-label={"Select "+e.at}/>
            <span><b>{checkNames[e.check]} {e.scenario}</b><small>{new Date(e.at).toLocaleString()} · {e.run.slice(0,8)} {saved?.find(p=>p.id===e.profile)?.name}</small>{e.detail}</span>
            <strong data-outcome={e.outcome}>{e.outcome}</strong>
          </label>)}
          <div className="etc-line">{before>0&&<Link to={url(target.id,mode)}>Latest</Link>}{page.before>0&&<Link to={url(target.id,mode,page.before)}>Older results</Link>}</div>
        </section>
        {report&&<section className="etc-panel"><h2>{say("শেয়ার করার আগে মিলিয়ে নিন","Review before sharing")}</h2>
          <pre>{report}</pre><div className="etc-line">
            <button onClick={download}>TXT</button><button onClick={()=>window.print()}>Print / PDF</button>
            <button onClick={async()=>{try{await navigator.clipboard.writeText(report);setNotice("Copied");}catch{setNotice("Select and copy the preview text.");}}}>Copy</button>
            {typeof navigator!=="undefined"&&typeof navigator.share==="function"&&<button className="etc-primary" onClick={()=>void onShare()}>{say("নিজে শেয়ার করুন","Share…")}</button>}
            <button onClick={()=>setReport("")}>{say("বন্ধ করুন","Close")}</button></div>
          {createPortal(<pre id="uat-print-only">{report}</pre>,document.body)}
        </section>}
      </div>
    </div>
  </main>;
}
