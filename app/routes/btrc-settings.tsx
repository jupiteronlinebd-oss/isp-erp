import { collectorDisplayText } from "../lib/collector-display";
import {COLLECTOR_PROTOCOLS,COLLECTOR_MODES,COLLECTOR_ALERT_CHANNELS,defaultCollectorAlerts,type CollectorAlertChannel,type CollectorAlertPolicy,type CollectorPolicy,type CollectorSlot} from "../lib/dnsb-collector-policy";
import { useEffect, useState } from "react";
import { useLoaderData } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!(session.role==="admin"||session.role==="super_admin"||hasPermission(session,"btrc.accounting.manage")))throw new Response("Forbidden",{status:403});
 return {haAdmin:session.role==="admin"||session.role==="super_admin"};
}
type Setting={router_id:number;router_name:string;accounting_enabled:number;session_enabled:number;usage_enabled:number;flow_enabled:number;nat_enabled:number;dns_enabled:number;sampling_interval_seconds:number;retention_days:number};
const card:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:15};
const label:React.CSSProperties={fontSize:12,color:"#475569",fontWeight:650,display:"block",marginBottom:6};
const input:React.CSSProperties={padding:9,border:"1px solid #cbd5e1",borderRadius:7,width:"100%",background:"#fff"};
export default function BtrcSettings(){
 const {t}=useUiLanguage();
 const {haAdmin}=useLoaderData<typeof loader>();
 const [rows,setRows]=useState<Setting[]>([]),[loading,setLoading]=useState(true),[saving,setSaving]=useState<number|null>(null),[error,setError]=useState(""),[message,setMessage]=useState("");
 const load=()=>{setLoading(true);fetch("/api/btrc-accounting-settings",{cache:"no-store"}).then(async r=>{const j=await r.json();if(!r.ok||!j.success)throw new Error(j.error||"Settings load failed");setRows(j.routers||[])}).catch(e=>setError(e.message)).finally(()=>setLoading(false))};
 useEffect(()=>{load()},[]);
 const change=(id:number,key:keyof Setting,value:number)=>setRows(old=>old.map(x=>{if(x.router_id!==id)return x;if(key==="accounting_enabled"&&value===0)return {...x,accounting_enabled:0,session_enabled:0,usage_enabled:0,flow_enabled:0,nat_enabled:0,dns_enabled:0};return {...x,[key]:value}}));
 const save=async(row:Setting)=>{setSaving(row.router_id);setError("");setMessage("");try{const r=await fetch("/api/btrc-accounting-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(row)});const j=await r.json();if(!r.ok||!j.success)throw new Error(j.error||"Save failed");setMessage("Saved settings for "+row.router_name)}catch(e){setError(e instanceof Error?e.message:"Save failed")}finally{setSaving(null)}};
 const toggle=(row:Setting,key:"accounting_enabled"|"session_enabled"|"usage_enabled"|"flow_enabled"|"nat_enabled"|"dns_enabled",title:string)=><label style={{display:"flex",gap:8,alignItems:"center",fontSize:12,color:"#334155"}}><input type="checkbox" checked={!!row[key]} disabled={key!=="accounting_enabled"&&!row.accounting_enabled} onChange={e=>change(row.router_id,key,e.target.checked?1:0)}/>{t(title)}</label>;
 return <main style={{maxWidth:1200,margin:"0 auto",padding:18,color:"#1e293b"}}>
 <header style={{marginBottom:16}}><h1 style={{fontSize:24,margin:"0 0 5px"}}>{t("BTRC Accounting Settings")}</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Router-wise collection controls. New routers remain disabled until an authorized user enables collection.")}</p></header>
 <div style={{...card,background:"#fffbeb",borderColor:"#fde68a",fontSize:12,color:"#92400e",marginBottom:14}}>{t("Safety: Flow, NAT and DNS domain metadata can generate high-volume or sensitive records. Keep them OFF unless separately approved and tested. Retention is enforced automatically: operational, network and audit logs plus Monthly BTRC DIS snapshots are retained for 1825 days (5 years). Financial accounting records (invoices, payments and ledger) are retained for the lifetime of the ERP.")}</div>
 {error?<p style={{color:"#b91c1c",fontSize:13}}>{collectorDisplayText(t(error),"receiver")}</p>:null}{message?<p style={{color:"#166534",fontSize:13}}>{message.startsWith("Saved settings for ")?`${t("Saved settings for")} ${message.slice("Saved settings for ".length)}`:t(message)}</p>:null}
 {loading?<p>{t("Loading routers…")}</p>:rows.length===0?<div style={card}>{t("No registered network-ingest routers found. Register routers first; settings will appear here.")}</div>:<div style={{display:"grid",gap:12}}>{rows.map(row=><section key={row.router_id} style={card}>
 <div style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}><div><h2 style={{fontSize:16,margin:"0 0 4px"}}>{row.router_name}</h2><span style={{fontSize:11,color:"#64748b"}}>{t("Router ID")}: {row.router_id}</span></div>{toggle(row,"accounting_enabled","Enable BTRC accounting for this router")}</div>
 <div style={{display:"flex",gap:18,flexWrap:"wrap",marginTop:14,padding:"12px 0",borderTop:"1px solid #e2e8f0",borderBottom:"1px solid #e2e8f0"}}>
 {toggle(row,"session_enabled","PPPoE Sessions")}{toggle(row,"usage_enabled","Usage Samples")}{toggle(row,"flow_enabled","Flow Logs")}{toggle(row,"nat_enabled","NAT Mapping")}{toggle(row,"dns_enabled","DNS Domain Metadata")}
 </div>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12,marginTop:13}}>
 <label><span style={label}>{t("Sampling interval (seconds)")}</span><input style={input} type="number" min={30} max={3600} step={30} value={row.sampling_interval_seconds} onChange={e=>change(row.router_id,"sampling_interval_seconds",Number(e.target.value))}/></label>
 <label><span style={label}>{t("Retention policy (days)")}</span><input style={input} type="number" min={1825} max={1825} step={1} value={1825} readOnly/></label>
 </div>
 <div style={{display:"flex",justifyContent:"flex-end",marginTop:12}}><button disabled={saving===row.router_id} onClick={()=>save(row)} style={{padding:"9px 16px",border:0,borderRadius:8,background:"#1d4ed8",color:"#fff",fontWeight:700}}>{saving===row.router_id?t("Saving…"):t("Save Router Settings")}</button></div>
 </section>)}</div>}
 {haAdmin&&<><DNSBCollectorDraft/><HaBackupConfiguration/></>}
 </main>;
}

type HaDraft={
 local_wireguard_ip:string;oracle_wireguard_ip:string;oracle_region:string;
 receiver_port:number;r2_bucket:string;r2_endpoint:string;alert_email:string
};
const emptyHaDraft:HaDraft={
 local_wireguard_ip:"",oracle_wireguard_ip:"",oracle_region:"",
 receiver_port:6514,r2_bucket:"",r2_endpoint:"",alert_email:""
};
function HaBackupConfiguration(){
 const {t}=useUiLanguage();
 const [form,setForm]=useState<HaDraft>(emptyHaDraft);
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false);
 const [error,setError]=useState(""),[message,setMessage]=useState("");
 const [lastSaved,setLastSaved]=useState<string|null>(null);
 useEffect(()=>{
   let mounted=true;
   fetch("/api/btrc-ha-config",{credentials:"same-origin",cache:"no-store"})
     .then(async r=>{
       const j=await r.json();
       if(!r.ok||!j.success)throw new Error(j.error||"BTRC HA settings are unavailable");
       if(mounted){setForm({...emptyHaDraft,...j.config});setLastSaved(j.updated_at||null)}
     })
     .catch(e=>{if(mounted)setError(e instanceof Error?e.message:"Unable to load configuration")})
     .finally(()=>{if(mounted)setLoading(false)});
   return()=>{mounted=false};
 },[]);
 const update=(key:keyof HaDraft,value:string|number)=>setForm(old=>({...old,[key]:value}));
 const save=async()=>{
   setError("");setMessage("");setSaving(true);
   try{
     const r=await fetch("/api/btrc-ha-config",{
       method:"POST",credentials:"same-origin",cache:"no-store",
       headers:{"Content-Type":"application/json"},body:JSON.stringify(form)
     });
     const j=await r.json();
     if(!r.ok||!j.success)throw new Error(j.error||"Unable to save draft");
     setMessage(j.message||"Configuration draft saved.");
     setLastSaved(new Date().toISOString());
   }catch(e){setError(e instanceof Error?e.message:"Unable to save configuration")}
   finally{setSaving(false)}
 };
 const field=(title:string,key:keyof HaDraft,placeholder:string,type="text")=>
   <label style={{display:"grid",gap:6,fontSize:12,fontWeight:650,color:"#334155"}}>
    {title}
    <input type={type} autoComplete="off" value={form[key]} placeholder={placeholder}
      min={key==="receiver_port"?1025:undefined} max={key==="receiver_port"?65535:undefined}
      onChange={e=>update(key,key==="receiver_port"?Number(e.currentTarget.value):e.currentTarget.value)}
      style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8,width:"100%",boxSizing:"border-box"}}/>
   </label>;
 return <section aria-label={t("BTRC high-availability backup configuration")} style={{...card,marginTop:18,background:"#f8fafc"}}>
   <h2 style={{fontSize:20,margin:"0 0 4px"}}>{t("BTRC High Availability · Local / Remote Receiver / Cloudflare")}</h2>
   <p style={{fontSize:13,color:"#475569",margin:"0 0 12px"}}>
     {t("Add or edit receiver and backup destination metadata below. This is an admin-only configuration draft, not an active connection. Saving cannot enable RouterOS logging, create Remote Receiver servers, or upload customer data.")}
   </p>
   <div style={{padding:"10px 12px",borderRadius:8,background:"#fff7ed",border:"1px solid #fed7aa",color:"#9a3412",fontSize:12,marginBottom:12}}>
     {t("Do not paste passwords, WireGuard private keys, R2 access keys or customer logs here. Set secrets directly on each authorized Ubuntu receiver. Live health and backup status remain unverified until independent hosts pass testing.")}
   </div>
   {error&&<p role="alert" style={{color:"#b91c1c",fontSize:13}}>{collectorDisplayText(t(error),"receiver")}</p>}
   {message&&<p role="status" style={{color:"#166534",fontSize:13}}>{collectorDisplayText(t(message),"receiver")}</p>}
   {loading?<p>{t("Loading draft…")}</p>:<div style={{display:"grid",gap:13}}>
     <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
       {field(t("Local receiver · WireGuard IPv4"),"local_wireguard_ip","10.99.99.1")}
       {field(t("Remote Receiver · WireGuard IPv4"),"oracle_wireguard_ip","10.99.99.3")}
       {field(t("Receiver TCP port"),"receiver_port","6514","number")}
       {field(t("Remote Receiver region (label)"),"oracle_region","ap-mumbai-1")}
       {field(t("Private R2 BTRC bucket name"),"r2_bucket","jupiterbd-btrc-log-backups")}
       {field(t("R2 S3 HTTPS endpoint"),"r2_endpoint","https://ACCOUNT_ID.r2.cloudflarestorage.com")}
       {field(t("Failure alert email"),"alert_email","noc@example.com","email")}
     </div>
     <p style={{fontSize:12,color:"#475569",margin:0}}>
       Backup plan: completed Dhaka-day archives, encrypted with an offline-held age key,
       00:30 daily plus hourly retry, separate prefixes for Local/Remote Receiver, no automatic deletion.
       These settings describe your intended setup; they do not change host configuration automatically.
     </p>
     <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
       <span style={{fontSize:11,color:"#64748b"}}>
         {t("Status: Draft only · Local / Remote Receiver / R2 not verified")}
         {lastSaved?" · "+t("Last saved")+" "+lastSaved:""}
       </span>
       <button type="button" onClick={save} disabled={saving} style={{padding:"10px 16px",color:"#fff",fontWeight:700,background:"#164e91",border:0,borderRadius:8,cursor:"pointer"}}>
         {saving?t("Saving…"):t("Save BTRC HA Draft")}
       </button>
     </div>
     <a href="https://github.com/jupiteronlinebd-oss/isp-erp/blob/main/docs/BTRC_HA_LOG_CAPTURE.md"
       target="_blank" rel="noopener noreferrer" style={{fontSize:12,color:"#1167a0"}}>
       {t("Receiver installation, secure key setup and disaster-recovery checklist")}
     </a>
   </div>}
 </section>;
}


type CollectorDraft={name:string;host:string;port:number;auth_type:"password"|"token";username:string;tls:true;primary_requested:boolean};
const defaultCollector:CollectorDraft={name:"Local DNSB-LOG",host:"",port:443,auth_type:"password",username:"",tls:true,primary_requested:true};
function LegacyDNSBCollectorDraft(){
 const [form,setForm]=useState<CollectorDraft>(defaultCollector);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
 useEffect(()=>{let live=true;fetch("/api/dnsb-collectors",{cache:"no-store"}).then(async r=>{const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||"Unable to load");if(live)setForm(j.config||defaultCollector)}).catch(e=>{if(live)setError(String(e.message||e))});return()=>{live=false}},[]);
 const change=<K extends keyof CollectorDraft>(key:K,value:CollectorDraft[K])=>setForm(old=>({...old,[key]:value}));
 const save=async()=>{setBusy(true);setError("");setMessage("");try{const r=await fetch("/api/dnsb-collectors",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||"Save failed");setMessage("Draft saved. Local collector is NOT connected and Primary has NOT been activated.")}catch(e){setError(e instanceof Error?e.message:"Save failed")}finally{setBusy(false)}};
 return <section style={{...card,marginTop:18}} aria-label="DNSB-LOG Collector Management">
  <h2 style={{fontSize:20,margin:"0 0 5px"}}>DNSB-LOG · Collector Management</h2>
  <p style={{fontSize:12,color:"#92400e"}}>Registration draft only · Status: Not configured / Not verified. No password or API token is accepted here. Existing Remote Receiver and backup remain unchanged.</p>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12}}>
   <label style={label}>Collector Name<input style={input} value={form.name} maxLength={80} onChange={e=>change("name",e.target.value)}/></label>
   <label style={label}>Server IP / Domain<input style={input} placeholder="collector.example.com" value={form.host} maxLength={253} onChange={e=>change("host",e.target.value)}/></label>
   <label style={label}>HTTPS Port<input style={input} type="number" min={1} max={65535} value={form.port} onChange={e=>change("port",Number(e.target.value))}/></label>
   <label style={label}>Authentication Type<select style={input} value={form.auth_type} onChange={e=>change("auth_type",e.target.value as CollectorDraft["auth_type"])}><option value="password">Username / Password (pending secure setup)</option><option value="token">API Token (pending secure setup)</option></select></label>
   <label style={label}>Username<input style={input} autoComplete="off" value={form.username} maxLength={100} onChange={e=>change("username",e.target.value)}/></label>
  </div>
  <div style={{display:"flex",gap:18,flexWrap:"wrap",marginTop:12,fontSize:13}}>
   <label><input type="checkbox" checked readOnly/> TLS required</label>
   <label><input type="checkbox" checked={form.primary_requested} onChange={e=>change("primary_requested",e.target.checked)}/> Request Local as Primary (not active)</label>
  </div>
  <p style={{fontSize:12,color:"#64748b"}}>Connection testing, secure credential provisioning, online/offline heartbeat and failover will become available only after an authenticated collector API and secret-storage integration are implemented and verified. Saving cannot switch production log routing.</p>
  {error&&<p role="alert" style={{color:"#b91c1c"}}>{collectorDisplayText(error,"receiver")}</p>}
  {message&&<p role="status" style={{color:"#166534"}}>{collectorDisplayText(message,"receiver")}</p>}
  <button type="button" disabled={busy} onClick={save} style={{padding:"10px 16px",background:"#164e91",color:"white",border:0,borderRadius:8}}>{busy?"Saving…":"Save Collector Draft"}</button>
 </section>
}


type SlotDraftView={revision:number;policy:CollectorPolicy;configuredSlots:number[]};
const protocolName:Record<CollectorSlot["protocol"],string>={syslog_udp:"Syslog UDP",syslog_tcp:"Syslog TCP",syslog_tls:"Syslog TLS",rest_api:"REST API",mysql:"MySQL",postgresql:"PostgreSQL"};
const modeName:Record<CollectorPolicy["mode"],string>={auto:"Auto-Failover Chain",manual:"Manual Active Pinning",mirror:"Dual / Mirror Backup"};
const alertChannelName:Record<CollectorAlertChannel,string>={whatsapp:"WhatsApp",sms:"SMS",email:"Email",android_push:"Android app push",dashboard:"ERP dashboard banner",telegram:"Telegram",webhook:"Custom webhook"};
function DNSBCollectorDraft(){
 const [view,setView]=useState<SlotDraftView|null>(null),[legacy,setLegacy]=useState(false),[secrets,setSecrets]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const load=()=>{setBusy(true);setNotice("");setSecrets({});fetch("/api/dnsb-collectors?view=slots",{cache:"no-store",credentials:"same-origin"}).then(async r=>{
  const j=await r.json();if(j.code==="tenant_binding_required"){setLegacy(true);return;}
  if(!r.ok||!j.success)throw Error("Collector settings unavailable");
  setView({revision:j.revision,policy:j.policy,configuredSlots:j.configuredSlots});setLegacy(false);
 }).catch(()=>setNotice("Collector settings unavailable; no changes made.")).finally(()=>setBusy(false));};
 useEffect(()=>{load()},[]);
 const setPolicy=(patch:Partial<CollectorPolicy>)=>setView(old=>old?{...old,policy:{...old.policy,...patch}}:old);
 const alerts=view?.policy.alerts??defaultCollectorAlerts();
 const setAlerts=(patch:Partial<CollectorAlertPolicy>)=>setPolicy({alerts:{...alerts,...patch}});

 const edit=(id:number,patch:Partial<CollectorSlot>)=>setView(old=>old?{...old,policy:{...old.policy,slots:old.policy.slots.map(s=>s.slot===id?{...s,...patch}:s)}}:old);
 const priority=(id:number,rank:number)=>setView(old=>{
  if(!old)return old;const selected=old.policy.slots.find(s=>s.slot===id),other=old.policy.slots.find(s=>s.priority===rank);
  if(!selected||!other)return old;return {...old,policy:{...old.policy,slots:old.policy.slots.map(s=>s.slot===id?{...s,priority:rank}:s.slot===other.slot?{...s,priority:selected.priority}:s)}};
 });
 const save=async()=>{
  if(!view||busy)return;setBusy(true);setNotice("");
  try{
   const r=await fetch("/api/dnsb-collectors",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"save_slots",revision:view.revision,policy:view.policy,secrets})});
   const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||"Collector draft rejected");
   setView({revision:j.revision,policy:j.policy,configuredSlots:j.configuredSlots});setSecrets({});setNotice("Draft saved. No collector or log routing activated.");
  }catch(e){setSecrets({});setNotice(e instanceof Error?e.message:"Save failed");}finally{setBusy(false);}
 };
 if(legacy)return <LegacyDNSBCollectorDraft/>;
 return <section style={{...card,marginTop:18}} aria-label="DNSB-LOG Collector Management">
  <h2>DNSB-LOG · Collector Management</h2>
  <p>Four configurable slots · Draft only · No verified connection or active failover.</p>
  {!view?<button type="button" onClick={load} disabled={busy}>Reload collector settings</button>:<>
   <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
    <label style={label}>Operation mode<select style={input} value={view.policy.mode} onChange={e=>setPolicy({mode:e.target.value as CollectorPolicy["mode"]})}>{COLLECTOR_MODES.map(mode=><option key={mode} value={mode}>{modeName[mode]}</option>)}</select></label>
    {view.policy.mode==="manual"&&<label style={label}>Pinned collector<select style={input} value={view.policy.manualSlot} onChange={e=>setPolicy({manualSlot:Number(e.target.value)})}>{view.policy.slots.map(s=><option key={s.slot} value={s.slot}>Collector {s.slot}</option>)}</select></label>}
   </div>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,260px),1fr))",gap:12}}>
    {view.policy.slots.map(s=><fieldset key={s.slot} style={{border:"1px solid #cbd5e1",borderRadius:8,padding:10,minWidth:0}} disabled={busy}>
     <legend>Collector {s.slot}</legend>
     <label style={label}>Name<input style={input} maxLength={80} value={s.name} onChange={e=>edit(s.slot,{name:e.target.value})}/></label>
     <label style={label}>Priority<select style={input} value={s.priority} onChange={e=>priority(s.slot,Number(e.target.value))}>{[1,2,3,4].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
     <label style={label}>Type<select style={input} value={s.kind} onChange={e=>edit(s.slot,{kind:e.target.value as CollectorSlot["kind"]})}><option value="managed">Managed collector</option><option value="external">External log server</option></select></label>
     <label style={label}>Server IP / Host<input style={input} maxLength={253} value={s.host} onChange={e=>edit(s.slot,{host:e.target.value})}/></label>
     <label style={label}>Port<input style={input} type="number" min={1} max={65535} value={s.port??""} onChange={e=>edit(s.slot,{port:e.target.value===""?null:Number(e.target.value)})}/></label>
     <label style={label}>Protocol<select style={input} value={s.protocol} onChange={e=>{edit(s.slot,{protocol:e.target.value as CollectorSlot["protocol"]});setSecrets(old=>{const next={...old};delete next[String(s.slot)];return next;});}}>{COLLECTOR_PROTOCOLS.map(p=><option key={p} value={p}>{protocolName[p]}</option>)}</select></label>
     <label style={label}>Username / API ID<input style={input} autoComplete="off" maxLength={100} value={s.username} onChange={e=>edit(s.slot,{username:e.target.value})}/></label>
     {!["syslog_udp","syslog_tcp"].includes(s.protocol)&&<label style={label}>Password / secret<input style={input} type="password" autoComplete="new-password" maxLength={4096} placeholder={view.configuredSlots.includes(s.slot)?"Stored (leave unchanged)":"Not configured"} value={secrets[String(s.slot)]??""} onChange={e=>setSecrets(old=>{const next={...old};if(e.target.value)next[String(s.slot)]=e.target.value;else delete next[String(s.slot)];return next;})}/></label>}
     <label style={label}><input type="checkbox" checked={Object.hasOwn(secrets,String(s.slot))&&secrets[String(s.slot)]===""} onChange={e=>setSecrets(old=>{const next={...old};if(e.target.checked)next[String(s.slot)]="";else delete next[String(s.slot)];return next;})}/> Clear saved secret</label>
     <label style={label}><input type="checkbox" checked={s.requested} onChange={e=>edit(s.slot,{requested:e.target.checked})}/> Include in requested policy (not active)</label>
     <button type="button" disabled title="Verified host transport and sync runner not yet connected">Test Connection &amp; Sync</button>
    </fieldset>)}
   </div>
   <fieldset disabled={busy} style={{border:"1px solid #cbd5e1",borderRadius:8,padding:12,marginTop:12}}>
    <legend>Downtime, log-stop &amp; recovery alerts</legend>
    <label style={label}><input type="checkbox" checked={alerts.enabled} onChange={e=>setAlerts({enabled:e.target.checked})}/> Request collector alerts (draft only)</label>
    <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
      {COLLECTOR_ALERT_CHANNELS.map(channel=><label key={channel} style={label}><input type="checkbox" checked={alerts.channels[channel]} onChange={e=>setAlerts({channels:{...alerts.channels,[channel]:e.target.checked}})}/> {alertChannelName[channel]}</label>)}
    </div>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:12}}>
      {([["cooldownMinutes","Alert cooldown (minutes)"],["heartbeatMinutes","Heartbeat timeout (minutes)"],["logSilenceMinutes","Expected log silence (minutes)"]] as const).map(([key,title])=><label key={key} style={label}>{title}<input style={input} type="number" min={1} max={1440} value={alerts[key]} onChange={e=>setAlerts({[key]:Number(e.target.value)})}/></label>)}
    </div>
    <p>Disk critical alert at 90%; existing earlier storage warnings stay unchanged. Recovery requires fresh verified evidence. Channels use existing approved provider settings; delivery is not active from this draft.</p>
   </fieldset>
   <p>Plain Syslog transports cannot confirm durable storage. Connection tests require an approved host, secure transport and verified source mapping. No credentials are sent to the control plane.</p>
   <button type="button" disabled={busy} onClick={save}>Save Collector Draft</button>{" "}<button type="button" disabled={busy} onClick={load}>Reload</button>
  </>}
  {notice&&<p role="status">{collectorDisplayText(notice,"receiver")}</p>}
 </section>;
}
