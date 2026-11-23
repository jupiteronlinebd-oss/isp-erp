import { useEffect, useRef, useState } from "react";
import { categories, dotted, subnetRange, type IpamMap, type IpamSource, type MapRow } from "../lib/ipam";
import { useUiLanguage } from "../lib/use-ui-language";

const api = "/api/ip-management";
const format = (n:number) => n.toLocaleString(undefined,{maximumFractionDigits:2});
const mbps = (n:number|null) => n===null?"—":format(n/1e6);
const time = (raw:string|null) => raw ? new Date(/Z$|[+-]\d\d:\d\d$/.test(raw)?raw:raw.replace(" ","T")+"Z").toLocaleString("en-GB",{timeZone:"Asia/Dhaka",hour12:false}) : "—";
const colors = ["#3367bb","#b53b73","#047e98","#16815b","#96731d"];
function state(row:MapRow|undefined) {
  if(!row)return "unknown";
  if(row.conflict)return "conflict";
  if(row.stale)return "stale";
  if(row.allocation==="released" && !row.seen && !row.customer)return "free";
  return row.reach;
}
const names = {online:"Online",offline:"Offline",conflict:"Conflict",unknown:"Unmeasured",stale:"Stale",free:"Free (registry)"};

type Summary=Pick<IpamMap,"total"|"online"|"offline"|"conflicts"|"rate"|"lastReport"|"enabled"|"discovery"|"heartbeat">;
type Details=Pick<IpamMap,"rows"|"grid"|"cidr"|"subnets"|"page"|"hasNext">;
function Observations({data,select}:{data:Details;select:(ip:string)=>void}){
  const {t}=useUiLanguage(),range=subnetRange(data.cidr);
  const cells=new Map(data.grid.map(r=>[r.ip,r]));
  return <>
    {range&&<><div className="ipam-map-heading"><h3>{range.cidr}</h3><div className="ipam-legend">{(Object.keys(names) as (keyof typeof names)[]).map(k=><span key={k}><i data-ip-state={k}/>{t(names[k])}</span>)}</div></div>
    <div className="ipam-grid" aria-label={t("IP reachability map")}>{Array.from({length:range.high-range.low+1},(_,i)=>{
      const ip=dotted(range.low+i),s=state(cells.get(ip));
      return <button key={ip} type="button" aria-label={ip+" · "+t(names[s])} title={ip+" · "+t(names[s])} data-ip-state={s} onClick={()=>select(ip)}>{(range.low+i)%256}</button>;
    })}</div></>}
    <div className="ipam-table-wrap"><table><thead><tr>{["IP address","Reachability","MAC / interface / VLAN","Client / PPPoE","RX / TX (Mbps)","Traffic counters (MB)"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead>
    <tbody>{data.rows.map(r=>{
      const s=state(r),total=Object.values(r.bytes).reduce((sum,n)=>sum+n,0);
      return <tr key={r.ip}><td><strong>{r.ip}</strong><small>{r.sources.join(" · ")}</small>{r.allocation&&<small>{t(r.allocation)}</small>}</td>
        <td><span className="ipam-status" data-ip-state={s}>{t(names[s])}</span><small>{time(r.seen)}{r.latency!=null?" · "+format(r.latency)+" ms":""}</small></td>
        <td>{r.macs.join(" / ")||"—"}<small>{[...r.interfaces,...r.vlans.map(v=>"VLAN "+v)].join(" · ")}</small></td>
        <td>{r.customer||r.allocatedClient||r.users.join(" / ")||r.dhcp.join(" / ")||"—"}{(r.customer||r.allocatedClient)&&<small>{r.users.join(" / ")}</small>}</td>
        <td>{mbps(r.rx)} / {mbps(r.tx)}</td><td>{Object.keys(r.bytes).length ? <>
          {total>0&&<div className="ipam-bars" aria-hidden="true">{categories.map((k,i)=>r.bytes[k]!==undefined&&<i key={k} style={{width:(100*r.bytes[k]!/total)+"%",background:colors[i]}}/>)}</div>}
          <small>{categories.map(k=>k+" "+(r.bytes[k]===undefined?"—":format(r.bytes[k]!/1e6))).join(" · ")}</small></>:t("Unmeasured")}</td></tr>;
    })}{!data.rows.length&&<tr><td colSpan={6}>{t("No matching observations")}</td></tr>}</tbody></table></div>

    <p className="ipam-note">{t("Traffic is measured from per-host counters. Unmeasured or expired samples show a dash.")}</p>
  </>;
}

export default function IpamLiveMap() {
  const {t}=useUiLanguage();
  const [sources,setSources]=useState<IpamSource[]>([]),[selected,setSelected]=useState("");
  const [canManage,setCanManage]=useState(false),[loaded,setLoaded]=useState(false),[listError,setListError]=useState("");
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      try {
        const r=await fetch(api+"?view=sources",{cache:"no-store",signal:controller.signal});
        const body=await r.json() as {success?:boolean;sources:IpamSource[];canManage:boolean;error?:string};
        if(!r.ok||!body.success)throw new Error(body.error||"Router list unavailable");
        if(controller.signal.aborted)return;
        setSources(body.sources);setCanManage(body.canManage);setSelected(old=>body.sources.some(s=>String(s.id)===old)?old:String(body.sources[0]?.id??""));
        setListError("");setLoaded(true);
      }catch(e){if(!controller.signal.aborted){setSources([]);setSelected("");setListError(e instanceof Error?e.message:"Router list unavailable");}}
    }
    void load();return ()=>controller.abort();
  },[revision]);
  const source=sources.find(s=>String(s.id)===selected);
  return <section className="ipam-live" data-menu-key="ipam-live-map"><header><div><h2>{t("IP reachability and traffic")}</h2></div>
    <label>{t("Reporting router")} <select name="ipam-source" value={selected} onChange={e=>setSelected(e.target.value)}>
      {!sources.length&&<option value="">—</option>}{sources.map(s=><option value={s.id} key={s.id}>{s.name} · HTTPS #{s.id}</option>)}</select></label></header>
    {listError?<p role="alert">{listError} <button type="button" onClick={()=>setRevision(v=>v+1)}>{t("Retry")}</button></p>:
    source?<RouterMap key={source.id} source={source} canManage={canManage}/>:<p role="status">{t(loaded?"No reporting routers in your Branch/POP":"Loading routers")}</p>}
  </section>;
}


function RouterMap({source,canManage}:{source:IpamSource;canManage:boolean}){
  const {t}=useUiLanguage();
  const [kind,setKind]=useState("all"),[today,setToday]=useState(false),[q,setQ]=useState(""),[search,setSearch]=useState("");
  const [page,setPage]=useState(1),[cidr,setCidr]=useState(""),[draft,setDraft]=useState("");
  const [rev,setRev]=useState(0),[summary,setSummary]=useState<Summary|null>(null),[details,setDetails]=useState<Details|null>(null);
  const [failure,setFailure]=useState(""),[busy,setBusy]=useState(false);
  useEffect(()=>{const timer=setTimeout(()=>{setSearch(q);setPage(1);},250);return ()=>clearTimeout(timer);},[q]);
  useEffect(()=>{const timer=setInterval(()=>{if(!document.hidden)setRev(n=>n+1);},60000);return ()=>clearInterval(timer);},[]);
  const base=new URLSearchParams({router_id:String(source.id),kind,today:today?"1":"0"}).toString();
  const [summaryKey,setSummaryKey]=useState("");
  const cycle=base+"&revision="+rev;
  useEffect(()=>{
    const ac=new AbortController();setFailure("");
    fetch(api+"?view=summary&"+base,{signal:ac.signal,cache:"no-store"}).then(read).then(body=>{
      if(!ac.signal.aborted){setSummary(body);setSummaryKey(cycle);}
    }).catch(e=>{if(!ac.signal.aborted){setFailure(e.message);setSummary(null);}});
    return ()=>ac.abort();
  },[base,rev]);
  useEffect(()=>{
    if(summaryKey!==cycle)return;
    const ac=new AbortController();setDetails(null);
    const filters=new URLSearchParams({q:search,page:String(page),cidr});
    fetch(api+"?view=map&"+base+"&"+filters,{signal:ac.signal,cache:"no-store"}).then(read).then(body=>{
      if(!ac.signal.aborted)setDetails(body);
    }).catch(e=>{if(!ac.signal.aborted)setFailure(e.message);});
    return ()=>ac.abort();
  },[base,summaryKey,page,search,cidr,rev]);
  async function configure(){
    if(!summary||busy)return;
    setBusy(true);setFailure("");
    try{
      await read(await fetch(api,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({operation:"ipam_source",router_id:source.id,enabled:!summary.enabled,expected:summary.enabled})}));
      setRev(n=>n+1);
    }catch(e){setFailure(e instanceof Error?e.message:"Collection update failed");}
    finally{setBusy(false);}
  }
  return <><div className="ipam-toolbar">
    <a href={"/modules/mikrotik/telemetry/setup?router_id="+source.id+"#mikrotik-agent-setup"}>{t("Router Telemetry Setup")}</a>
    <button type="button" name="ipam-refresh" onClick={()=>setRev(n=>n+1)}>{t("Refresh")}</button>
    {summary&&canManage&&<button type="button" name="ipam-enable" disabled={busy} onClick={()=>void configure()}>{t(summary.enabled?"Disable IPAM collection":"Enable IPAM collection")}</button>}
    </div>
    <div className="ipam-toolbar" role="group" aria-label={t("IP type")}>{[["all","All IPs"],["public","Public IPs"],["private","Private IPs (PPPoE / Local)"]].map(([k,label])=>
      <button type="button" key={k} name={"ipam-"+k} aria-pressed={k===kind} onClick={()=>{setKind(k);setPage(1);setCidr("");setDraft("");setQ("");setSearch("");}}>{t(label)}</button>)}
      <label><input name="ipam-today" type="checkbox" checked={today} onChange={e=>{setToday(e.target.checked);setPage(1);}}/> {t("Seen today (Dhaka)")}</label></div>
    {failure&&<p role="alert">{failure}</p>}
    {summary&&summaryKey.startsWith(base+"&revision=")?<><div className="ipam-kpis">
    {[[t("Total IPs"),summary.total],[t("Online"),summary.online],[t("Offline"),summary.offline],[t("Conflict"),summary.conflicts],
      [t("Measured RX + TX"),summary.rate===null?"—":mbps(summary.rate)+" Mbps"]].map(([k,v])=><div key={k}><span>{k}</span><strong>{v}</strong></div>)}</div>
    <p className="ipam-note">{t("Last IPAM report")} {time(summary.lastReport)} · {t("Router heartbeat")} {time(summary.heartbeat)} (BD)</p>
    {(!summary.enabled||!summary.discovery)&&<p role="status">{t(!summary.enabled?"IPAM collection is off for this router.":"Auto discovery is off in router settings.")}</p>}
    <div className="ipam-toolbar"><input name="ipam-search" aria-label={t("Search IP, MAC, VLAN or PPPoE")} placeholder={t("Search IP, MAC, VLAN or PPPoE")} value={q} onChange={e=>setQ(e.target.value)}/>
      <form onSubmit={e=>{e.preventDefault();const r=subnetRange(draft);if(!draft||r&&[24,30,31,32].includes(r.bits)){setCidr(r?.cidr||"");setFailure("");}else setFailure(t("Choose /24, /30, /31 or /32."));}}>
        <input name="ipam-cidr" aria-label={t("Subnet")} list={"ipam-subnets-"+source.id} placeholder={details?.cidr||"IPv4 /24, /30, /31, /32"} value={draft} onChange={e=>setDraft(e.target.value)}/>
        <datalist id={"ipam-subnets-"+source.id}>{details?.subnets.map(n=><option key={n} value={n}/>)}</datalist>
        <button type="submit">{t("Show subnet")}</button></form></div>
    {details?<><Observations data={details} select={setQ}/><div className="ipam-toolbar">
      <button name="ipam-prev" type="button" disabled={page<=1} onClick={()=>setPage(n=>n-1)}>{t("Previous")}</button>
      <span>{t("Page")} {page}</span><button name="ipam-next" type="button" disabled={!details.hasNext} onClick={()=>setPage(n=>n+1)}>{t("Next")}</button></div></>:
      !failure&&<p role="status">{t("Loading observations")}</p>}</>:!failure&&<p role="status">{t("Loading observations")}</p>}</>;
}
async function read(response:Response){
  const result=await response.json() as any;
  if(!response.ok||!result.success)throw new Error(result.error||"IPAM unavailable");
  return result;
}
