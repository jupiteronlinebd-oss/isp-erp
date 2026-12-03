import {useEffect,useId,useRef,useState} from "react";
import {observationTime,rateLabel,sparklinePath,trafficSeries,validRouterLiveData,type RouterLiveData,type RouterPingReading} from "../lib/router-workspace-display";
import {RouterObservationAge,useRouterDisplayTime} from "./RouterObservationAge";

type Props={id:number;interval:number|null;ping?:boolean;graph?:boolean;scope?:unknown;onReadings?:(id:number,data:RouterLiveData|null)=>void};
export function RouterLiveReadings({id,interval,ping=true,graph=true,scope,onReadings}:Props){
  const [state,setState]=useState<{id:number;scope:unknown;data:RouterLiveData|null;failed:boolean}|null>(null);
  const callback=useRef(onReadings);callback.current=onReadings;
  const access=useRef({id,scope,ping,graph,epoch:0});
  if(access.current.id!==id||access.current.scope!==scope||access.current.ping!==ping||access.current.graph!==graph)access.current={id,scope,ping,graph,epoch:access.current.epoch+1};
  // Refresh persisted observations; the one-second clock below is display-only.
  // A slower saved interval remains slower, with no overlapping read requests.
  const refreshSeconds=Math.max(10,interval??30);
  useEffect(()=>{
    if(!ping&&!graph)return;
    const controller=new AbortController(),epoch=access.current.epoch;let timer:ReturnType<typeof setTimeout>;
    const current=()=>!controller.signal.aborted&&access.current.epoch===epoch;
    callback.current?.(id,null);
    async function read(){
      if(document.visibilityState==="hidden"){timer=setTimeout(read,refreshSeconds*1000);return;}
      try{
        const response=await fetch("/api/mikrotik/workspace?tab=routers&readings=1&router_id="+id,{signal:controller.signal,credentials:"same-origin",cache:"no-store"});
        if(!response.ok)throw Error("Router readings unavailable.");
        const value:unknown=await response.json();
        if(!validRouterLiveData(value))throw Error("Invalid router readings.");
        const data:RouterLiveData={...(ping&&value.pings!==undefined?{pings:value.pings}:{}),...(graph&&"traffic" in value?{traffic:value.traffic}:{}),...(graph&&value.history?{history:value.history}:{})};
        if(current()){setState({id,scope,data,failed:false});callback.current?.(id,data);}
      }catch{if(current()){setState({id,scope,data:null,failed:true});callback.current?.(id,null);}}
      finally{if(current())timer=setTimeout(read,refreshSeconds*1000);}
    }
    void read();return()=>{controller.abort();clearTimeout(timer);};
  },[id,interval,refreshSeconds,ping,graph,scope]);
  if(!ping&&!graph)return null;
  const current=state?.id===id&&state.scope===scope?state:null;
  return <RouterTelemetryPanel data={current?.data??null} failed={current?.failed??false} ping={ping} graph={graph}/>;
}

function PingReading({reading}:{reading:RouterPingReading}){
  const available=reading.latency_ms!==null,loss=reading.packet_loss;
  const status=loss!==null&&loss>=100?"error":loss!==null&&loss>0?"warning":available?"success":"unknown";
  return <li data-health={status} title={reading.status+(loss===null?"":" · "+loss+"% packet loss")}>
    <span>{reading.target_label||reading.target_key}</span><strong>{available?reading.latency_ms!.toLocaleString(undefined,{maximumFractionDigits:2})+" ms":"—"}</strong>
    {loss!==null&&loss>0&&<small>{loss}% loss</small>}
  </li>;
}

export function RouterTelemetryPanel({data,failed=false,ping=true,graph=true}:{data:RouterLiveData|null;failed?:boolean;ping?:boolean;graph?:boolean}){
  const [kpi,setKpi]=useState<"both"|"rx"|"tx">("both"),gradient=useId().replaceAll(":",""),now=useRouterDisplayTime();
  ping=ping&&(!data||Object.hasOwn(data,"pings"));graph=graph&&(!data||Object.hasOwn(data,"traffic")||Object.hasOwn(data,"history"));
  const traffic=graph?data?.traffic:null,stamp=observationTime(traffic?.observed_at),stale=stamp!==null&&now!==null&&now-stamp>180_000;
  const history=graph&&data?trafficSeries(data):[],max=Math.max(0,...history.flatMap(row=>kpi==="rx"?[row.rx_bps]:kpi==="tx"?[row.tx_bps]:[row.rx_bps,row.tx_bps]));
  const paths=(["rx","tx"] as const).filter(key=>kpi==="both"||kpi===key).map(key=>({key,path:sparklinePath(history,key==="rx"?"rx_bps":"tx_bps",max)}));
  if(!ping&&!graph)return null;
  return <section className="router-live-panel" aria-label="Live router readings" data-menu-key="network.router.live-readings">
    {graph&&<><div className="router-live-heading"><h4>Traffic</h4><label className="router-kpi-select"><span className="router-sr-only">Traffic KPI</span><select name="router_traffic_kpi" aria-label="Traffic KPI" value={kpi} onChange={event=>setKpi(event.target.value as typeof kpi)}><option value="both">Rx + Tx</option><option value="rx">Rx only</option><option value="tx">Tx only</option></select></label></div>
      <div className="router-rate-grid" data-stale={stale}>
        {(kpi==="both"||kpi==="rx")&&<div data-direction="rx"><span>↓ Receive</span><strong>{rateLabel(traffic?.rx_bps)}</strong></div>}
        {(kpi==="both"||kpi==="tx")&&<div data-direction="tx"><span>↑ Transmit</span><strong>{rateLabel(traffic?.tx_bps)}</strong></div>}
      </div>
      {history.length>1?<svg className="router-traffic-sparkline" viewBox="0 0 320 82" role="img" aria-label={"Measured "+(kpi==="both"?"receive and transmit":kpi==="rx"?"receive":"transmit")+" traffic from "+history.length+" observations"} preserveAspectRatio="none">
        <defs>{paths.map(({key})=><linearGradient key={key} id={gradient+key} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={key==="rx"?"var(--erp-primary,#0088cc)":"var(--erp-accent,#7a2382)"} stopOpacity=".27"/><stop offset="100%" stopColor={key==="rx"?"var(--erp-primary,#0088cc)":"var(--erp-accent,#7a2382)"} stopOpacity=".02"/></linearGradient>)}</defs>
        <path d="M8,72 L312,72" className="router-chart-grid"/>{paths.map(({key,path})=><g key={key} data-series={key}><path d={path+" L312,72 L8,72 Z"} fill={"url(#"+gradient+key+")"}/><path d={path} className="router-chart-line" fill="none" stroke={key==="rx"?"var(--erp-primary,#0088cc)":"var(--erp-accent,#7a2382)"}/></g>)}
      </svg>:<div className="router-chart-empty">{failed?"Traffic readings unavailable.":data?.traffic?"Waiting for another measured sample.":data?"Waiting for a recent traffic report.":"Loading traffic readings…"}</div>}
      <div className="router-sample-meta"><span>{stale?"Last measured sample":stamp!==null?"Measured sample":"Source timestamp unavailable"}</span>{stamp!==null&&<RouterObservationAge at={traffic?.observed_at}/>}</div>
    </>}
    {ping&&<div className="router-ping-readings" data-menu-key="network.router.ping-readings"><h4>Ping &amp; packet loss</h4>{data?.pings?.length?<ul>{data.pings.map(reading=><PingReading key={reading.target_key} reading={reading}/>)}</ul>:<p role="status">{failed?"Ping readings unavailable.":data?"No enabled ping targets reported.":"Loading ping readings…"}</p>}</div>}
  </section>;
}

/** A summary of the same per-router reads. It makes no extra requests and
 * displays only targets returned by the authorized configured-target query. */
export function RouterPingSummary({routers}:{routers:{id:number;name:string;readings:RouterLiveData|null|undefined}[]}){
  const targets=new Map<string,{label:string;values:number[];reported:number;loss:number|null;names:string[]}>();
  for(const router of routers)for(const ping of router.readings?.pings??[]){
    const target=targets.get(ping.target_key)??{label:ping.target_label||ping.target_key,values:[],reported:0,loss:null,names:[]};
    target.reported++;target.names.push(router.name);if(ping.latency_ms!==null)target.values.push(ping.latency_ms);if(ping.packet_loss!==null)target.loss=Math.max(target.loss??0,ping.packet_loss);
    targets.set(ping.target_key,target);
  }
  if(!targets.size)return null;
  return <section className="router-ping-summary" aria-label="Multi-target ping summary" data-section-key="network.ping.summary"><div><span className="router-eyebrow">Network pulse</span><h2>Multi-target ping</h2><small>From the routers in this view</small></div><ul>{[...targets].map(([key,target])=>{
    const low=Math.min(...target.values),high=Math.max(...target.values),format=(v:number)=>v.toLocaleString(undefined,{maximumFractionDigits:1});
    return <li key={key} data-health={target.loss===100?"error":(target.loss??0)>0?"warning":target.values.length?"success":"unknown"} title={target.names.join(", ")}><span>{target.label}</span><strong>{target.values.length?(low===high?format(low):format(low)+"–"+format(high))+" ms":"—"}</strong><small>{target.values.length}/{target.reported} reporting{target.loss!==null&&target.loss>0?" · "+target.loss+"% max loss":""}</small></li>;
  })}</ul></section>;
}
