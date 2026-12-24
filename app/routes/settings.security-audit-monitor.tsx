import {useState} from "react";
import {useLoaderData,useFetcher,Link,type LoaderFunctionArgs} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {securityAuditView} from "../lib/security-audit-monitor.server";
import type {SecurityAuditEnv,Provider} from "../lib/security-audit-vault.server";
import "../styles/security-audit-monitor.css";
export const headers=()=>({"Cache-Control":"private, no-store","Vary":"Cookie"});
export async function loader({context,request}:LoaderFunctionArgs){
 try{const data=await securityAuditView(context.cloudflare.env as SecurityAuditEnv,request);
 return Response.json(data,{headers:headers()});}catch(e){if(e instanceof Response)throw e;throw new Response("Security audit monitor unavailable",{status:503,headers:headers()});}
}
const tabs=["github","cloudflare","alerts"] as const;
export default function SecurityAuditMonitor(){
 const rows=useLoaderData<typeof loader>() as Awaited<ReturnType<typeof securityAuditView>>;
 const {language,t}=useUiLanguage(),bn=language==="bn";
 const [tab,setTab]=useState<(typeof tabs)[number]>("github");
 const f=useFetcher<{ok:boolean}>(); const busy=f.state!=="idle";
 const row=rows.find(x=>x.provider===tab);
 function submit(e:React.FormEvent<HTMLFormElement>,provider:Provider,revision:number,op:string){
  e.preventDefault();const fd=new FormData(e.currentTarget);
  f.submit({provider,revision,op,password:String(fd.get("password")??""),...(op==="save"?{enabled:fd.get("enabled")==="on",target:String(fd.get("target")??""),token:String(fd.get("token")??""),threshold:Number(fd.get("threshold")??0)}:{confirm:fd.get("confirm")==="on"})},{method:"post",action:"/api/security-audit-monitor",encType:"application/json"});
  e.currentTarget.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(x=>x.value="");
 }
 const L=(en:string,বাংলা:string)=>bn?বাংলা:en;
 const labels:Record<string,string>={clones:L("Clones (14 days)","ক্লোন (১৪ দিন)"),views:L("Views (14 days)","ভিউ (১৪ দিন)"),forks:L("Forks","ফর্ক"),collaborators:L("Collaborators","সহযোগী"),pushes:L("Push activity","পুশ কার্যক্রম"),actions:L("Actions runs","অ্যাকশন রান"),webhooks:L("Webhooks","ওয়েবহুক"),audit:L("Audit events (24 hours)","অডিট ইভেন্ট (২৪ ঘণ্টা)"),workers:"Workers",d1:"D1",r2:"R2",dns:"DNS",secrets:L("Secret changes","সিক্রেট পরিবর্তন"),login:L("Login events (where provided)","লগইন ইভেন্ট (উপলব্ধ হলে)"),other:L("Other activity","অন্যান্য কার্যক্রম"),legacy_audit:L("Legacy audit (bounded page)","পুরনো অডিট (সীমিত পৃষ্ঠা)"),audit_scope:L("Audit coverage","অডিটের পরিধি")};
 const statuses:Record<string,string>={ok:L("Available","উপলব্ধ"),denied:L("Permission denied","অনুমতি নেই"),limited:L("Rate / page limit","রেট / পৃষ্ঠা সীমা"),unavailable:L("Unavailable","অনুপলব্ধ"),unsupported:L("Capability not exposed","সুবিধাটি উপলব্ধ নয়")};
 const password=<label>{L("Owner password","মালিকের পাসওয়ার্ড")}<input type="password" name="password" required autoComplete="current-password" maxLength={256}/></label>;
 return <main className="security-monitor"><Link to="/settings/master">{t("Master Settings")}</Link><h1>{t("Platform Security Audit Monitor")}</h1><p>{L("Read-only metadata, encrypted snapshots (up to 30 recent details), no individual clone identities.","শুধু-পঠন মেটাডেটা, এনক্রিপ্টেড স্ন্যাপশট (সাম্প্রতিক সর্বোচ্চ ৩০টি বিবরণ); ব্যক্তিগত ক্লোন পরিচয় নেই।")}</p>
 <div className="security-monitor-layout"><nav aria-label={L("Monitor sections","মনিটরের বিভাগ")}>{tabs.map(name=><button type="button" key={name} aria-current={tab===name?"page":undefined} onClick={()=>setTab(name)}>{name==="github"?"GitHub":name==="cloudflare"?"Cloudflare":L("Alerts","সতর্কতা")}</button>)}</nav>
 <section className="security-monitor-card">
 {tab==="alerts"?<><h2>{L("Owner alerts","মালিকের সতর্কতা")}</h2>{rows.filter(r=>r.enabled&&r.alert).map(r=><p role="alert" key={r.provider}>{r.provider}: {r.alertKind?.includes("clone_spike")?L("Clone threshold exceeded or baseline changed","ক্লোন সীমা অতিক্রম বা বেসলাইন পরিবর্তন"):L("Fork or collaborator baseline changed","ফর্ক বা সহযোগীর বেসলাইন পরিবর্তিত হয়েছে")} · {new Date(r.alert).toLocaleString(language)}</p>)}
 {!rows.some(r=>r.enabled&&r.alert)&&<p>{L("No recorded alerts for active providers.","সক্রিয় প্রোভাইডারে কোনো সতর্কতা নেই।")}</p>}</>:row&&<>
 <h2>{row.provider==="github"?"GitHub":"Cloudflare"} · {row.enabled?L("ON","চালু"):L("OFF","বন্ধ")}</h2>
 <form key={row.provider+":"+row.revision} onSubmit={e=>submit(e,row.provider,row.revision,"save")}>
 <label>{row.provider==="github"?L("Repository (owner/name)","রিপোজিটরি (মালিক/নাম)"):L("Account ID","অ্যাকাউন্ট আইডি")}<input name="target" required defaultValue={row.target} maxLength={140}/></label>
 <label>{L("Read-only access token (blank keeps saved token)","শুধু-পঠন টোকেন (খালি থাকলে আগের টোকেন)")}<input type="password" name="token" autoComplete="new-password" maxLength={2048} required={!row.configured}/></label>
 {row.provider==="github"&&<label>{L("Daily clone alert threshold (0 = off)","দৈনিক ক্লোন সতর্কতার সীমা (০ = বন্ধ)")}<input type="number" name="threshold" min={0} max={1000000} defaultValue={row.threshold} required/></label>}
 <label><input type="checkbox" name="enabled" defaultChecked={row.enabled}/> {L("Enable monitoring","মনিটর চালু করুন")}</label>{password}
 <button disabled={busy}>{L("Save configuration","কনফিগারেশন সংরক্ষণ")}</button></form>
 {row.enabled&&<><h3>{L("Latest verified snapshot","সর্বশেষ যাচাইকৃত স্ন্যাপশট")}</h3><p>{row.lastChecked?new Date(row.lastChecked).toLocaleString(language):L("Not checked yet","এখনো যাচাই হয়নি")}</p>
 <dl>{Object.entries(row.snapshot??{}).map(([key,value])=><div key={key}><dt>{labels[key]??key}</dt><dd>{statuses[value.status]??statuses.unavailable}{value.status==="ok"&&<> · {value.count??"—"} {value.unique!==undefined&&<> / {value.unique} {L("unique","স্বতন্ত্র")}</>}</>}</dd>{value.details?.length? <ul>{value.details.map((d,i)=><li key={i}>{[d.identity,d.role,d.ip,d.kind?labels[d.kind]??d.kind:undefined,d.time,d.outcome?({success:L("Success","সফল"),failure:L("Failure","ব্যর্থ"),cancelled:L("Cancelled","বাতিল"),skipped:L("Skipped","বাদ"),timed_out:L("Timed out","সময় শেষ"),neutral:L("Neutral","নিরপেক্ষ"),action_required:L("Action required","পদক্ষেপ প্রয়োজন"),stale:L("Stale","পুরনো")}[d.outcome]??L("Unknown","অজানা")):undefined].filter(Boolean).join(" · ")}</li>)}</ul>:null}{value.daily?.map(d=><small key={d.day}>{d.day}: {d.count} / {d.unique} {L("unique","স্বতন্ত্র")} · </small>)}</div>)}</dl>
 <form onSubmit={e=>submit(e,row.provider,row.revision,"check")}>{password}<button disabled={busy}>{L("Request check on next scheduled run","পরবর্তী নির্ধারিত সময়ে যাচাই করুন")}</button></form>
 {row.provider==="github"&&<form onSubmit={e=>submit(e,row.provider,row.revision,"baseline")}><h3>{row.baseline?L("Replace approved baseline","অনুমোদিত বেসলাইন বদলান"):L("Approve current baseline","বর্তমান বেসলাইন অনুমোদন")}</h3><label><input type="checkbox" name="confirm" required/> {L("I reviewed the current fork and collaborator state independently.","আমি বর্তমান ফর্ক ও সহযোগীর অবস্থা আলাদাভাবে যাচাই করেছি।")}</label>{password}<button disabled={busy}>{L("Approve baseline","বেসলাইন অনুমোদন")}</button></form>}
 </>}
 </>}
 {f.data&&<p role="status">{f.data.ok?L("Saved. Scheduled checks use only enabled providers.","সংরক্ষিত। কেবল চালু প্রোভাইডার যাচাই হবে।"):L("Request rejected. Refresh and check permissions / configuration.","অনুরোধ প্রত্যাখ্যাত। রিফ্রেশ করে অনুমতি ও কনফিগারেশন যাচাই করুন।")}</p>}
 </section></div></main>;
}
