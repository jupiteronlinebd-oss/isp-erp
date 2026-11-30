import type {RouterCardData} from "../lib/router-card";

export function RouterCardReadings({data,modes,interval}:{data:RouterCardData;modes:{key:string;label:string}[];interval?:number|null}){
  const summary=data.counts;
  return <>
    <div className="device-mode-list" aria-label="Connection modes in priority order">{modes.map((mode,index)=>{
      const status=data.states[mode.key]??"Standby";
      return <span className="device-pill" data-status={status} key={mode.key} title={"Priority "+(index+1)}><i aria-hidden="true"/>{mode.label}<span>{status}</span></span>;
    })}</div>
    {summary&&<dl className="subscriber-summary" aria-label="PPPoE accounts">{([["Total PPPoE","total"],["Active / Online","online"],["Offline","offline"],["Disabled","disabled"]] as const).map(([label,key])=><div key={key} title={key==="disabled"?"Disabled accounts are included in the total.":undefined}><dt>{label}</dt><dd>{summary[key]?.toLocaleString()??"—"}</dd></div>)}</dl>}
    <dl className="device-metrics">{Object.entries(data.metrics).map(([key,v])=><div key={key}><dt>{key}</dt><dd>{key==="Last Poll"&&typeof v==="string"?<time dateTime={v.includes("T")?v:v.replace(" ","T")+"Z"}>{v.replace("T"," ").replace(/(?:\.\d+)?Z$/,"")} UTC</time>:v??"—"}{key==="Last Poll"&&interval&&<small>{interval}s interval</small>}</dd></div>)}</dl>
  </>;
}
