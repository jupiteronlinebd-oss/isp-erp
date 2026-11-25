import { useEffect, useId, useRef, useState, type ReactNode, type ComponentPropsWithoutRef } from "react";
import { createPortal } from "react-dom";
import { useUiLanguage } from "../lib/use-ui-language";
import { restoreDisclosureFocus } from "./ListColumns";

export type RatePoint={sampled_at:string;download_bps:number|null;upload_bps:number|null};
type NetworkSummary={
 success:boolean;customer_id:number;optical_state:string;
 optical:null|{olt_name:string;pon_port_key:string;onu_key:string;serial_number:string|null;mac_address:string|null;distance_m:number|null;rx_power_dbm:number|null;tx_power_dbm:number|null;status:string;last_seen_at:string|null};
 traffic:{download_bps:number|null;upload_bps:number|null;sampled_at:string|null;state:string;history:RatePoint[]};
};
const stamp=(value:string|null)=>{
 if(!value)return NaN;
 const iso=value.replace(" ","T");
 return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso)?iso:iso+"Z");
};
const date=(value:string|null)=>Number.isFinite(stamp(value))?new Date(stamp(value)).toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}):"—";

function remoteIpHref(value:string):string|null{
 const ipv4=value.split(".");
 if(ipv4.length===4&&ipv4.every(part=>/^(?:0|[1-9]\d{0,2})$/.test(part)&&Number(part)<=255))return `http://${value}/`;
 const ipv6=value.startsWith("[")&&value.endsWith("]")?value.slice(1,-1):value;
 if(!ipv6.includes(":")||!/^[\da-fA-F:.]+$/.test(ipv6))return null;
 // URL's IPv6 parser verifies compression, group count and embedded IPv4.
 // The character gate excludes domains, credentials, ports, scopes and paths.
 try{return new URL(`http://[${ipv6}]/`).href;}catch{return null;}
}

/** Open only the verified current-session IP; never substitute an allocation. */
export function ClientRemoteIpLink({ip,state,children,sourceColumns}:{ip?:string|null;state?:string;children?:ReactNode;sourceColumns?:string[]}){
 const {t}=useUiLanguage(),label=typeof ip==="string"?ip.trim():"";
 const href=state==="live"&&label?remoteIpHref(label):null;
 const content=children??(label||"—");
 if(!href)return <span className="client-remote-ip" data-ip-state={state||"unknown"} title={t(state==="stale"?"Stale observation":"No current PPPoE IP")}>{content}</span>;
 const link=<a className="client-remote-ip-link" data-menu-key="client-remote-ip" data-ip-state="live" href={href} target="_blank" rel="noopener noreferrer" title={t("Live PPPoE IP")+": "+label}>{content}</a>;
 const sources=[...new Set(sourceColumns||[])];
 if(children==null||!sources.length)return link;
 // Visibility belongs to the underlying network fields while the username
 // remains readable. Permission checks must happen before an IP is passed in.
 return <span className="client-remote-username" data-remote-columns={sources.join(" ")}>
  <span className="client-remote-fallback">{content}</span>
  {sources.reduceRight<ReactNode>((node,column)=><span data-list-col={column}>{node}</span>,link)}
 </span>;
}

// Two disclosures on the same row share only an outstanding read. Results are
// not retained across closes, navigation, staff changes or permission changes.
const outstanding=new Map<number,{controller:AbortController;promise:Promise<NetworkSummary>;readers:number;settled:boolean}>();
function readSummary(customerId:number){
 let entry=outstanding.get(customerId);
 if(!entry){
  const controller=new AbortController();
  entry={controller,promise:Promise.resolve(null as unknown as NetworkSummary),readers:0,settled:false};
  const current=entry;
  current.promise=fetch("/api/nms?view=customer&customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store",signal:controller.signal})
   .then(async response=>{if(!response.ok)throw Error("Unavailable");return await response.json() as NetworkSummary;})
   .then(result=>{if(!result.success||result.customer_id!==customerId)throw Error("Unavailable");return result;})
   .finally(()=>{current.settled=true;if(outstanding.get(customerId)===current)outstanding.delete(customerId);});
  outstanding.set(customerId,current);
 }
 const current=entry;current.readers++;
 return {promise:current.promise,release:()=>{current.readers--;if(!current.readers&&!current.settled){current.controller.abort();if(outstanding.get(customerId)===current)outstanding.delete(customerId);}}};
}

/** The existing, measured subscriber intervals only: never synthesize a chart. */
export function ClientTrafficSparkline({history,compact=false}:{history:RatePoint[]|null|undefined;compact?:boolean}){
 const {t}=useUiLanguage();
 const points=Array.isArray(history)?history:[],now=Date.now();
 const times=points.map(point=>stamp(point.sampled_at)).filter(Number.isFinite),left=Math.min(...times),right=Math.max(...times);
 const maximum=Math.max(1,...points.flatMap(point=>[point.download_bps,point.upload_bps]).filter((value):value is number=>value!==null&&Number.isFinite(value)&&value>=0));
 const lastMeasured=Math.max(...points.filter(point=>(point.download_bps!==null||point.upload_bps!==null)&&Number.isFinite(stamp(point.sampled_at))&&stamp(point.sampled_at)<=now).map(point=>stamp(point.sampled_at)));
 const segments=(key:"download_bps"|"upload_bps")=>{
  const lines:string[][]=[[]];
  for(const point of points){
   const time=stamp(point.sampled_at),rate=point[key];
   if(rate===null||!Number.isFinite(rate)||rate<0||!Number.isFinite(time)||time>now){if(lines.at(-1)!.length)lines.push([]);continue;}
   lines.at(-1)!.push((8+244*(time-left)/Math.max(1,right-left)).toFixed(2)+","+(64-56*rate/maximum).toFixed(2));
  }
  return lines.filter(line=>line.length>1).map(line=>line.join(" "));
 };
 const down=segments("download_bps"),up=segments("upload_bps");
 if(!(right>left&&right<=now&&lastMeasured>=now-180_000&&(down.length||up.length)))return compact?null:<p>{t("Not enough current traffic samples")}</p>;
 return <svg className={compact?"client-traffic-sparkline":"client-traffic-chart"} viewBox="0 0 260 72" role="img" aria-label={t("Measured subscriber bandwidth")}><title>{t("Download")+" / "+t("Upload")+": "+date(points.at(-1)?.sampled_at||null)}</title><path d="M8 64H252" stroke="currentColor" opacity=".15"/>{down.map((line,index)=><polyline key={"d"+index} points={line} fill="none" stroke="#1671e8" strokeWidth="2"/>)}{up.map((line,index)=><polyline key={"u"+index} points={line} fill="none" stroke="#169252" strokeWidth="2"/>)}</svg>;
}

/** Subscriber-scoped read on explicit open only. No router command or background polling. */
export function ClientNetworkDetails({customerId,allowed,label,mode="optical",modal=false,customerName,pppoeUsername,triggerProps}:{customerId:number;allowed:boolean;label?:ReactNode;mode?:"optical"|"traffic"|"diagnostics";modal?:boolean;customerName?:string|null;pppoeUsername?:string|null;triggerProps?:ComponentPropsWithoutRef<"button">&{"data-roster-action"?:string;"data-menu-key"?:string}}){
 const {t}=useUiLanguage(),id=useId();
 const [openFor,setOpenFor]=useState<number|null>(null),[result,setData]=useState<NetworkSummary|null>(null),[error,setError]=useState(false),[attempt,setAttempt]=useState(0);
 const open=openFor===customerId,data=result?.customer_id===customerId?result:null;
 const setOpen=(next:boolean|((current:boolean)=>boolean))=>setOpenFor((typeof next==="function"?next(open):next)?customerId:null);
 const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{setOpen(false);setData(null);setError(false);},[customerId,allowed]);
 useEffect(()=>{
  if(!open||!allowed||!Number.isSafeInteger(customerId)||customerId<1)return;
  let active=true;setData(null);setError(false);
  const read=readSummary(customerId);
  void read.promise.then(result=>{if(active)setData(result);}).catch(()=>{if(active)setError(true);});
  return()=>{active=false;read.release();};
 },[open,allowed,customerId,attempt]);
 useEffect(()=>{
  if(!open)return;
  panel.current?.focus();
  const close=(event:PointerEvent)=>{if(event.target instanceof Node&&!root.current?.contains(event.target)&&!dialog.current?.contains(event.target))setOpen(false);};
  document.addEventListener("pointerdown",close);
  return()=>document.removeEventListener("pointerdown",close);
 },[open]);
 useEffect(()=>{if(!open||!modal)return;const previous=trigger.current;dialog.current?.showModal();return()=>restoreDisclosureFocus(previous);},[open,modal]);
 if(!allowed)return null;
 const title=t(mode==="diagnostics"?"Live Traffic & ONU Diagnostics":mode==="traffic"?"Live bandwidth":"OLT / ONU details");
 const close=()=>{setOpen(false);if(!modal)trigger.current?.focus();};
 const value=(n:number|null|undefined,suffix:string)=>n===null||n===undefined||!Number.isFinite(n)?"—":n.toLocaleString("en-BD",{maximumFractionDigits:2})+suffix;
 const opticalState=data?.optical_state;
 const stateText=opticalState==="fresh"?"Fresh observation":opticalState==="stale"?"Stale observation":opticalState==="ambiguous"?"Multiple ONU mappings; verification required":opticalState==="unverified"?"ONU mapping needs verification":opticalState==="unmapped"?"No verified ONU mapping":opticalState==="unknown"?"Observation time unverified":"Optical data unavailable";
 const opticalContent=data&&<>
    <p className="client-network-freshness" data-state={opticalState}>{t(stateText)}</p>
    {data.optical&&<dl>{([
     ["OLT",data.optical.olt_name],["PON",data.optical.pon_port_key],["ONU",data.optical.onu_key],
     ["MAC",data.optical.mac_address||"—"],["Serial",data.optical.serial_number||"—"],
     ["Distance",value(data.optical.distance_m," m")],["RX Power",value(data.optical.rx_power_dbm," dBm")],
     ["TX Power",value(data.optical.tx_power_dbm," dBm")],["Observed status",data.optical.status],["Observed at",date(data.optical.last_seen_at)]
    ] as const).map(([name,content])=><div key={name}><dt>{t(name)}</dt><dd>{content}</dd></div>)}</dl>}
    {mode==="diagnostics"&&!data.optical&&<p>{t("No verified optical measurements available.")}</p>}
 </>;
 const trafficContent=data&&<>
    <div className="client-network-rates"><span>↓ {t("Download")} <b>{value(data.traffic.download_bps===null?null:data.traffic.download_bps/1_000_000," Mbps")}</b></span><span>↑ {t("Upload")} <b>{value(data.traffic.upload_bps===null?null:data.traffic.upload_bps/1_000_000," Mbps")}</b></span></div>
    <ClientTrafficSparkline history={data.traffic.history}/>
    <p className="client-network-freshness">{t("Last measured")}: {date(data.traffic.sampled_at)}</p>
    <small>{t("Measured intervals only. Missing samples remain gaps.")}</small>
 </>;
 const content=<>
   <header>{mode==="diagnostics"?<div><strong>{title}</strong>{customerName&&<div className="client-diagnostic-identity">{customerName}{pppoeUsername?" · "+pppoeUsername:""}</div>}</div>:<strong>{title}</strong>}<button type="button" aria-label={t("Close")} onClick={close}>×</button></header>
   {!data&&!error?<p role="status">{t("Loading…")}</p>:error?<div role="alert"><p>{t("Network details unavailable. Try again.")}</p><button type="button" onClick={()=>setAttempt(n=>n+1)}>{t("Retry")}</button></div>:data&&mode==="diagnostics"?<div className="client-diagnostic-panels">
    <section className="client-diagnostic-card"><h3>{t("Measured subscriber bandwidth")}</h3>{trafficContent}</section>
    <section className="client-diagnostic-card"><h3>{t("Optical & Hardware Health")}</h3>{opticalContent}<p className="client-network-freshness">{t("Temperature, voltage and physical switch port are not provided by this source.")}</p></section>
    <footer className="client-diagnostic-footer"><button type="button" onClick={()=>setAttempt(n=>n+1)}>{t("Refresh measurements")}</button><button type="button" onClick={close}>{t("Close")}</button></footer>
   </div>:mode==="optical"?opticalContent:trafficContent}
   {mode==="optical"&&data&&<button type="button" data-menu-key="refresh-laser" onClick={()=>setAttempt(value=>value+1)}>{t("Refresh Laser")}</button>}
 </>;
 return <div className={"client-network-details"+(modal?" roster-laser-action":"")} ref={root} onKeyDown={event=>{if(event.key==="Escape"&&open){event.stopPropagation();close();}}}>
  <button type="button" className="client-network-trigger" data-menu-key={mode==="diagnostics"?"client-network-diagnostics":mode==="traffic"?"client-bandwidth-details":"client-optical-details"} {...triggerProps} aria-expanded={open} aria-controls={open?id:undefined} ref={trigger} onClick={()=>setOpen(value=>!value)}>{label||title}{!modal&&<span aria-hidden="true"> ↗</span>}</button>
  {open&&(modal?createPortal(<dialog ref={dialog} data-roster-dialog={mode==="diagnostics"?"network-diagnostics":"laser"} className={"roster-action-dialog client-laser-dialog"+(mode==="diagnostics"?" client-diagnostics-dialog":"")} aria-label={mode==="diagnostics"?title:t("OLT Laser Check")} id={id} onCancel={()=>setOpen(false)} onClose={()=>setOpen(false)}><div className="roster-action-body" ref={panel} tabIndex={-1}>{content}</div></dialog>,root.current?.closest(".j-shell")||document.body)
   :<div className="client-network-popover" role="dialog" aria-label={title} id={id} ref={panel} tabIndex={-1}>{content}</div>)}
 </div>;
}
