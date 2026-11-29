import { UnifiedSearchBar } from "./UnifiedSearchBar";
import { useEffect, useState } from "react";
import { categories, dotted, subnetRange, type IpamMap, type IpamSource, type MapRow } from "../lib/ipam";
import { useUiLanguage } from "../lib/use-ui-language";

import { IpamAddressEditor, bindingStatus } from "./IpamAddressEditor";

const api = "/api/ip-management";
const format = (n:number) => n.toLocaleString(undefined,{maximumFractionDigits:2});
const mbps = (n:number|null) => n===null?"—":format(n/1e6);
const time = (raw:string|null) => raw ? new Date(/Z$|[+-]\d\d:\d\d$/.test(raw)?raw:raw.replace(" ","T")+"Z").toLocaleString("en-GB",{timeZone:"Asia/Dhaka",hour12:false}) : "—";
const colors = ["#3367bb","#b53b73","#047e98","#16815b","#96731d"];
function state(row:MapRow|undefined) {
  if(!row)return "unknown";
  if(row.conflict)return "conflict";
  if(row.stale)return "stale";
  if(row.allocation==="released" && !row.seen && !row.customer && !row.manual && !row.fixed)return "free";
  return row.reach;
}
const names = {online:"Online",offline:"Offline",conflict:"Conflict",unknown:"Unmeasured",stale:"Stale",free:"Free (registry)"};

type Summary=Pick<IpamMap,"managementReady"|"total"|"online"|"offline"|"conflicts"|"rate"|"lastReport"|"enabled"|"discovery"|"heartbeat">;
type Details=Pick<IpamMap,"rows"|"grid"|"cidr"|"subnets"|"page"|"hasNext">;
const paths={
  router:"M4 10h16v9H4z M7 10V5m10 5V5 M7 15h.01m3 0h.01m4 0h3",
  pulse:"M2 12h5l3-7 4 14 3-7h5",
  refresh:"M20 7v5h-5 M4 17v-5h5 M5.5 8a7 7 0 0 1 11-2L20 9 M4 15l3.5 3a7 7 0 0 0 11-2",
  grid:"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  list:"M4 6h2m4 0h10M4 12h2m4 0h10M4 18h2m4 0h10",
  search:"M21 21l-5-5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
  time:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l3 2",
  traffic:"M7 19V5m-4 4 4-4 4 4m6-4v14m-4-4 4 4 4-4",
  warning:"M12 3 2 20h20L12 3z M12 9v4m0 3v.1",
  online:"M3 12h4l3-6 4 12 3-6h4",
  offline:"M3 12h5m3 0h3m3 0h4",
  arrow:"M5 12h14m-6-6 6 6-6 6",
} as const;
function Icon({name}:{name:keyof typeof paths}){
  return <svg className="ipam-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}

function AddressMap({data,onSelect}:{data:Details;onSelect:(ip:string)=>void}){
  const {t}=useUiLanguage(),range=subnetRange(data.cidr);
  if(!range)return <p className="ipam-empty-compact">{t("Choose a subnet to view its addresses.")}</p>;
  const cells=new Map(data.grid.map(row=>[row.ip,row]));
  return <div className="ipam-map-body">
    <div className="ipam-map-heading"><h4>{range.cidr}</h4>
      <div className="ipam-legend">{(Object.keys(names) as (keyof typeof names)[]).map(k=><span key={k}><i data-ip-state={k}/>{t(names[k])}</span>)}</div>
    </div>
    <div className="ipam-grid" aria-label={t("IP reachability map")}>{Array.from({length:range.high-range.low+1},(_,i)=>{
      const ip=dotted(range.low+i),s=state(cells.get(ip));
      return <button key={ip} type="button" aria-label={ip+" · "+t(names[s])} title={ip+" · "+t(names[s])} data-ip-state={s} onClick={()=>onSelect(ip)}>{(range.low+i)%256}</button>;
    })}</div>
  </div>;
}
function AddressTable({rows,onEdit}:{rows:MapRow[];onEdit?:(row:MapRow)=>void}){
  const {t}=useUiLanguage();
  return <div className="ipam-table-wrap" role="region" aria-label={t("Address table")} tabIndex={0}><table className="ipam-table ipam-address-table">
    <thead><tr>{["IP address","Reachability","MAC / interface / VLAN","Client / PPPoE","RX / TX (Mbps)","Traffic counters (MB)"].map(label=><th scope="col" key={label}>{t(label)}</th>)}</tr></thead>
    <tbody>{rows.map(r=>{
      const s=state(r),total=Object.values(r.bytes).reduce((sum,n)=>sum+n,0);
      return <tr key={r.ip}>
        <td><strong className="ipam-address">{r.ip}</strong>{r.displayName&&<span className="ipam-display-name">{r.displayName}</span>}{r.manual&&<small>{t("Added manually")}</small>}{r.fixed&&<small className="ipam-reservation">{t("Fixed in ERP")}</small>}{bindingStatus(r.routerState)&&<small title={r.routerNote}>{t(bindingStatus(r.routerState))}</small>}{onEdit&&<button name={r.removed?"ipam-restore":"ipam-edit"} className="ipam-row-action" type="button" aria-label={t(r.removed?"Restore IP":"Edit IP")+" "+r.ip} onClick={()=>onEdit(r)}>{t(r.removed?"Restore IP":"Edit IP")}</button>}<small>{r.sources.join(" · ")}</small>{r.allocation&&<small>{t(r.allocation)}</small>}</td>
        <td><span className="ipam-status" data-ip-state={s}>{t(names[s])}</span><small>{time(r.seen)}{r.latency!=null?" · "+format(r.latency)+" ms":""}</small></td>
        <td data-mobile-label={t("MAC / interface / VLAN")}><span className="ipam-mono">{r.macs.join(" / ")||"—"}</span><small>{[...r.interfaces,...r.vlans.map(v=>"VLAN "+v)].join(" · ")}</small></td>
        <td data-mobile-label={t("Client / PPPoE")}>{r.customer||r.allocatedClient||r.users.join(" / ")||r.dhcp.join(" / ")||"—"}{(r.customer||r.allocatedClient)&&<small>{r.users.join(" / ")}</small>}</td>
        <td className="ipam-rate" data-mobile-label={t("RX / TX (Mbps)")}>{mbps(r.rx)} / {mbps(r.tx)}</td>
        <td data-mobile-label={t("Traffic counters (MB)")}>{Object.keys(r.bytes).length?<>{total>0&&<div className="ipam-bars" aria-hidden="true">{categories.map((k,i)=>r.bytes[k]!==undefined&&<i key={k} style={{width:100*r.bytes[k]!/total+"%",background:colors[i]}}/>)}</div>}
          <small>{categories.map(k=>k+" "+(r.bytes[k]===undefined?"—":format(r.bytes[k]!/1e6))).join(" · ")}</small></>:t("Unmeasured")}</td>
      </tr>;
    })}</tbody></table></div>;
}

export default function IpamLiveMap({active=true}:{active?:boolean}) {
  const {t}=useUiLanguage();
  const [sources,setSources]=useState<IpamSource[]>([]),[selected,setSelected]=useState("");
  const [canConfigureRouter,setRouterPermission]=useState(false);
  const [canManage,setCanManage]=useState(false),[loaded,setLoaded]=useState(false),[listError,setListError]=useState("");
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      try {
        const r=await fetch(api+"?view=sources",{cache:"no-store",signal:controller.signal});
        const body=await r.json() as {success?:boolean;sources:IpamSource[];canManage:boolean;canConfigureRouter?:boolean;error?:string};
        if(!r.ok||!body.success)throw new Error(body.error||"Router list unavailable");
        if(controller.signal.aborted)return;
        setRouterPermission(!!body.canConfigureRouter);setSources(body.sources);setCanManage(body.canManage);setSelected(old=>body.sources.some(s=>String(s.id)===old)?old:String(body.sources[0]?.id??""));
        setListError("");setLoaded(true);
      }catch(e){if(!controller.signal.aborted){setSources([]);setSelected("");setListError(e instanceof Error?e.message:"Router list unavailable");}}
    }
    void load();return ()=>controller.abort();
  },[revision]);
  const source=sources.find(s=>String(s.id)===selected);
  return <section className="ipam-live" data-menu-key="ipam-live-map" aria-label={t("Address monitoring")}>
    <div className="ipam-source-head">
      <div className="ipam-source-title"><span className="ipam-router-mark"><Icon name="router"/></span><h2>{t("IP reachability and traffic")}</h2></div>
      <label className="ipam-source-field">{t("Reporting router")}<select name="ipam-source" value={selected} onChange={e=>setSelected(e.target.value)}>
        {!sources.length&&<option value="">—</option>}{sources.map(s=><option value={s.id} key={s.id}>{s.name} · HTTPS #{s.id}</option>)}</select></label>
    </div>
    {listError?<p role="alert">{listError} <button type="button" onClick={()=>setRevision(v=>v+1)}>{t("Retry")}</button></p>:
      source?<RouterMap key={source.id} source={source} canConfigureRouter={canConfigureRouter} canManage={canManage} active={active}/>:<p role="status">{t(loaded?"No reporting routers in your Branch/POP":"Loading routers")}</p>}
  </section>;
}

function RouterMap({source,canManage,canConfigureRouter,active}:{source:IpamSource;canConfigureRouter:boolean;canManage:boolean;active:boolean}){
  const {t}=useUiLanguage();
  const [removed,setRemoved]=useState(false),[editor,setEditor]=useState<MapRow|null|undefined>(undefined),[notice,setNotice]=useState("");
  const [view,setView]=useState<"list"|"map">("list");
  const [kind,setKind]=useState("all"),[today,setToday]=useState(false),[q,setQ]=useState(""),[search,setSearch]=useState("");
  const [page,setPage]=useState(1),[cidr,setCidr]=useState(""),[draft,setDraft]=useState("");
  const [rev,setRev]=useState(0),[summary,setSummary]=useState<Summary|null>(null),[details,setDetails]=useState<Details|null>(null);
  const [failure,setFailure]=useState(""),[busy,setBusy]=useState(false);
  useEffect(()=>{const timer=setTimeout(()=>{setSearch(q);setPage(1);},250);return ()=>clearTimeout(timer);},[q]);
  useEffect(()=>{if(!active)return;const timer=setInterval(()=>{if(!document.hidden)setRev(n=>n+1);},60000);return ()=>clearInterval(timer);},[active]);
  const base=new URLSearchParams({router_id:String(source.id),kind,removed:removed?"1":"0",today:today?"1":"0"}).toString();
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
  const setupUrl="/modules/mikrotik/telemetry/setup?router_id="+source.id+"#mikrotik-agent-setup";
  const hasSummary=summary&&summaryKey.startsWith(base+"&revision=");
  const waiting=!removed&&!!summary&&summary.enabled&&summary.discovery&&!summary.lastReport;
  const metrics=summary?[
    {key:"total",label:"Total IPs",icon:"grid",value:format(summary.total)},
    {key:"online",label:"Online",icon:"online",value:format(summary.online)},
    {key:"offline",label:"Offline",icon:"offline",value:format(summary.offline)},
    {key:"conflict",label:"Conflict",icon:"warning",value:format(summary.conflicts)},
    {key:"traffic",label:"Measured RX + TX",icon:"traffic",value:mbps(summary.rate)},
  ] as const:[];
  function chooseKind(k:string){
    setKind(k);setPage(1);setCidr("");setDraft("");setQ("");setSearch("");
  }
  function selectAddress(ip:string){setQ(ip);setSearch(ip);setPage(1);setView("list");}
  return <>
    <div className="ipam-source-meta">
      <div className="ipam-timestamps">
        <span><Icon name="pulse"/><span>{t("Last IPAM report")}<b>{!summary?"—":summary.lastReport?time(summary.lastReport)+" (BD)":t("Not received")}</b></span></span>
        <span><Icon name="time"/><span>{t("Router heartbeat")}<b>{!summary?"—":summary.heartbeat?time(summary.heartbeat)+" (BD)":t("Not received")}</b></span></span>
      </div>
      <div className="ipam-actions"><a href={setupUrl}>{t("Router Telemetry Setup")}</a>
        <button type="button" name="ipam-refresh" onClick={()=>setRev(n=>n+1)}><Icon name="refresh"/>{t("Refresh")}</button>
        {summary&&canManage&&<button type="button" name="ipam-enable" disabled={busy} onClick={()=>void configure()}>{t(summary.enabled?"Disable IPAM collection":"Enable IPAM collection")}</button>}
      </div>
    </div>
    <div className="ipam-filter-row">
      <div className="ipam-segments" role="group" aria-label={t("IP type")}>{[["all","All IPs"],["public","Public IPs"],["private","Private IPs (PPPoE / Local)"]].map(([k,label])=>
        <button type="button" name={"ipam-"+k} key={k} aria-pressed={k===kind} onClick={()=>chooseKind(k)}>{t(label)}</button>)}</div>
      <label className="ipam-today"><input name="ipam-today" type="checkbox" checked={today} onChange={e=>{setToday(e.target.checked);setPage(1);}}/>{t("Seen today (Dhaka)")}</label>
    </div>
    {failure&&<p className="ipam-alert" role="alert">{failure}</p>}
    {summary&&hasSummary?<><dl className="ipam-kpis">{metrics.map(m=><div key={m.key} data-metric={m.key} data-menu-key={"ipam-metric-"+m.key}>
      <dt><span className="ipam-metric-icon"><Icon name={m.icon}/></span>{t(m.label)}</dt><dd>{m.value}{m.key==="traffic"&&summary.rate!==null&&<small>Mbps</small>}</dd>
    </div>)}</dl>
    {(!summary.enabled||!summary.discovery)&&<p className="ipam-alert" role="status">{t(!summary.enabled?"IPAM collection is off for this router.":"Auto discovery is off in router settings.")}</p>}
    <section className="ipam-panel ipam-observations" data-menu-key="ipam-observations">
      <div className="ipam-panel-head"><h3>{t(removed?"Removed IPs":"Observed addresses")}</h3>
        <div className="ipam-segments ipam-view" role="group" aria-label={t("Observation view")}>
          <button type="button" name="ipam-list-view" aria-pressed={view==="list"} onClick={()=>setView("list")}><Icon name="list"/>{t("Address table")}</button>
          <button type="button" name="ipam-map-view" disabled={removed} aria-pressed={view==="map"} onClick={()=>setView("map")}><Icon name="grid"/>{t("Subnet map")}</button>
        </div>
      </div>
      {summary.managementReady&&canManage&&<div className="ipam-manage-tools"><button className="ipam-primary" name="ipam-add-address" type="button" onClick={()=>{setEditor(null);setNotice("");}}>+ {t("Add IP")}</button>
        <button type="button" name="ipam-removed" aria-pressed={removed} onClick={()=>{setRemoved(!removed);setToday(false);chooseKind("all");setView("list");setEditor(undefined);setNotice("");}}>{t(removed?"Back to active list":"Removed IPs")}</button></div>}
      {notice&&<p className="ipam-action-notice" role="status">{notice}</p>}
      {editor!==undefined&&summary.managementReady&&canManage&&<IpamAddressEditor key={editor?.ip||"new"} row={editor} source={source} canConfigureRouter={canConfigureRouter} onClose={()=>setEditor(undefined)} onSaved={message=>{setNotice(message);setEditor(undefined);setRev(n=>n+1);}}/>}
      {view==="list"?<div className="ipam-query"><label className="ipam-search"><UnifiedSearchBar name="ipam-search" aria-label={t("Search IP, MAC, VLAN or PPPoE")} placeholder={t("Search IP, MAC, VLAN or PPPoE")} value={q} onQuery={value => setQ(value)} /></label></div>:
        <form className="ipam-query" onSubmit={e=>{e.preventDefault();const r=subnetRange(draft);if(!draft||r&&[24,30,31,32].includes(r.bits)){setCidr(r?.cidr||"");setFailure("");}else setFailure(t("Choose /24, /30, /31 or /32."));}}>
          <input name="ipam-cidr" aria-label={t("Subnet")} list={"ipam-subnets-"+source.id} placeholder={details?.cidr||"IPv4 /24, /30, /31, /32"} value={draft} onChange={e=>setDraft(e.target.value)}/>
          <datalist id={"ipam-subnets-"+source.id}>{details?.subnets.map(n=><option key={n} value={n}/>)}</datalist>
          <button type="submit" name="ipam-show-subnet">{t("Show subnet")}</button>
        </form>}
      {details?view==="map"?<AddressMap data={details} onSelect={selectAddress}/>:<>
        {details.rows.length?<AddressTable rows={details.rows} onEdit={summary.managementReady&&canManage?r=>{setEditor(r);setNotice("");}:undefined}/>:<div className="ipam-empty">
          <span className="ipam-empty-mark"><Icon name={waiting?"router":"search"}/></span>
          <h4>{t(removed?"No removed IPs":waiting?"Waiting for the first IP report":"No matching observations")}</h4>
          {waiting?<p>{t("Addresses will appear when this router sends its first IPAM heartbeat.")}</p>:q&&<button type="button" name="ipam-clear-search" onClick={()=>setQ("")}>{t("Clear search")}</button>}
        </div>}
        {(details.rows.length>0||page>1)&&<div className="ipam-pagination"><span>{t("Page")} {page}</span><div className="ipam-actions">
          <button name="ipam-prev" type="button" disabled={page<=1} onClick={()=>setPage(n=>n-1)}>{t("Previous")}</button>
          <button name="ipam-next" type="button" disabled={!details.hasNext} onClick={()=>setPage(n=>n+1)}>{t("Next")}<Icon name="arrow"/></button></div></div>}
      </>:!failure&&<p className="ipam-empty-compact" role="status">{t("Loading observations")}</p>}
    </section></>:!failure&&<p role="status">{t("Loading observations")}</p>}
  </>;
}

async function read(response:Response){
  const result=await response.json() as any;
  if(!response.ok||!result.success)throw new Error(result.error||"IPAM unavailable");
  return result;
}
