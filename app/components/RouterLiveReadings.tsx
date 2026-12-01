import {useEffect,useState} from "react";
type Live = {
  pings?:{target_key:string;target_label:string|null;latency_ms:number|null;packet_loss:number|null;status:string}[];
  traffic?:{rx_bps:number;tx_bps:number}|null;
};
export function RouterLiveReadings({id,interval}:{id:number;interval:number|null}) {
  const [data,setData]=useState<Live|null>(null),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function read(){
      try{
        const r=await fetch("/api/mikrotik/workspace?tab=routers&readings=1&router_id="+id,{signal:controller.signal,cache:"no-store"});
        if(!r.ok)throw Error();
        const value=await r.json() as Live;
        if(!controller.signal.aborted){setData(value);setFailed(false);}
      }catch{if(!controller.signal.aborted){setData(null);setFailed(true);}}
      finally{if(!controller.signal.aborted&&interval)timer=setTimeout(read,interval*1000);}
    }
    void read();return()=>{controller.abort();clearTimeout(timer);};
  },[id,interval]);
  if(!data)return <p role="status">{failed?"Router readings unavailable.":"Loading router readings…"}</p>;
  const mbps=(bps:number)=>(bps/1_000_000).toLocaleString(undefined,{maximumFractionDigits:2})+" Mbps";
  return <section aria-label="Live router readings">
    {data.pings&&<><h4>Ping &amp; packet loss</h4>{data.pings.length?<ul>{data.pings.map(p=><li key={p.target_key}>{p.target_label||p.target_key} · {p.status} · {p.latency_ms===null?"—":p.latency_ms+" ms"} · {p.packet_loss===null?"—":p.packet_loss+"% loss"}</li>)}</ul>:<p>Waiting for a recent ping report.</p>}</>}
    {"traffic" in data&&<><h4>Live traffic</h4><p>{data.traffic?"RX "+mbps(data.traffic.rx_bps)+" · TX "+mbps(data.traffic.tx_bps):"Waiting for a recent traffic report."}</p></>}
  </section>;
}
