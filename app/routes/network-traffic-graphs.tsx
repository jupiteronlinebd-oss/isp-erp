import "../components/network-management-nav.css";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useEffect, useMemo, useState } from "react";
import { redirect, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
export async function loader({context,request}:LoaderFunctionArgs){
 // A transient session-store failure is retryable, not a sign-out.
 const session=await getStaffSession(context.cloudflare.env as AuthEnv,request,false,{throwOnError:true})
  .catch(()=>{throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});});
 if(!session)throw redirect("/login");
 const allowed=(["mikrotik","olt","switch"] as const).filter(type=>hasPermission(session,"network."+type+".view"));
 if(!allowed.length)throw new Response("Graph category view permission required",{status:403});
 return {defaultType:allowed[0]};
}
import { useUiLanguage } from "../lib/use-ui-language";
import { buildTrafficSeries, parseTrafficTimestamp, trafficPointX } from "../lib/traffic-graph";

type DeviceType="mikrotik"|"olt"|"switch";
type Device={id:number;name:string};
type BucketUnit="minute"|"hour"|"day"|"month";
type Point={bucket?:string;bucket_unit?:BucketUnit;id:number;rx_bps:number|null;tx_bps:number|null;source_timestamp:string;last_source_timestamp?:string;received_at?:string;sample_count?:number;peak_rx_bps?:number;peak_tx_bps?:number};
type Folder={id:number;device_type:DeviceType;name:string};
type Favorite={id:number;folder_id:number;device_type:DeviceType;device_id:number;interface_name:string};
type FolderChart={favorite:Favorite;device_name:string;samples:Point[]};
type MeasuredInterface={name:string;last_source_timestamp:string;sample_count:number};
type ConfiguredGraph={id:number;device_type:DeviceType;device_id:number;interface_name:string;graph_title:string;enabled:number;created_by:number;created_at:string;btrc_shared:number};
type Payload={success:boolean;error?:string;type:DeviceType;allowed:DeviceType[];selectedDeviceId:number|null;selectedInterface:string;devices:Device[];interfaces:string[];measuredInterfaces:MeasuredInterface[];configuredGraphs:ConfiguredGraph[];samples:Point[];range:string;seriesMode:"raw"|"hourly_avg"|"daily_avg"|"lifetime_avg";from?:string;to?:string;folders:Folder[];favorites:Favorite[];charts?:FolderChart[];collector:string;note:string;canExport?:boolean;canManageFolders?:boolean;canConfigure?:boolean;canShare?:boolean};

const colors={rx:"var(--jupiter-cyan,#008fbe)",tx:"var(--jupiter-purple,#8a3bd0)"};
type TrafficUnit="Auto"|"bps"|"Kbps"|"Mbps"|"Gbps"|"Tbps";
type DisplayUnit=Exclude<TrafficUnit,"Auto">;
const unitFactor:Record<DisplayUnit,number>={bps:1,Kbps:1e3,Mbps:1e6,Gbps:1e9,Tbps:1e12};
const resolveTrafficUnit=(requested:TrafficUnit,maxBps:number):DisplayUnit=>{
 if(requested!=="Auto")return requested;
 if(maxBps>=1e12)return "Tbps";
 if(maxBps>=1e9)return "Gbps";
 if(maxBps>=1e6)return "Mbps";
 if(maxBps>=1e3)return "Kbps";
 return "bps";
};
const bangladeshDate=(offsetDays=0)=>new Date(Date.now()+6*3600000+offsetDays*86400000).toISOString().slice(0,10);
const formatTime=(s:string|number)=>{const ms=parseTrafficTimestamp(s);return Number.isFinite(ms)?new Date(ms).toLocaleString("en-GB",{timeZone:"Asia/Dhaka",hour12:false,day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit"}):"Unknown"};
// Bucket labels may be UTC or Bangladesh-local. Calendar adjacency is the same
// in either case; the plotted positions always use actual source timestamps.
function bucketTime(value:unknown,unit:BucketUnit):number{
 if(typeof value!=="string")return NaN;
 const pattern=unit==="month"?/^\d{4}-\d{2}$/:unit==="day"?/^\d{4}-\d{2}-\d{2}$/:unit==="hour"?/^\d{4}-\d{2}-\d{2}T\d{2}:00:00$/:/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/;
 if(!pattern.test(value))return NaN;
 const time=parseTrafficTimestamp(unit==="month"?value+"-01":value);
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,value.length)===value?time:NaN;
}
function adjacentBuckets(previous:Point,current:Point,mode:Payload["seriesMode"]):boolean{
 const knownUnit=mode==="hourly_avg"?"hour":mode==="daily_avg"?"day":undefined;
 const unit=previous.bucket_unit??knownUnit,nextUnit=current.bucket_unit??knownUnit;
 if(!unit||unit!==nextUnit||!["minute","hour","day","month"].includes(unit)||(knownUnit&&unit!==knownUnit))return false;
 const before=bucketTime(previous.bucket,unit),after=bucketTime(current.bucket,unit);
 if(!Number.isFinite(before)||!Number.isFinite(after))return false;
 if(unit==="month"){
  const next=new Date(before);next.setUTCMonth(next.getUTCMonth()+1);return next.getTime()===after;
 }
 return after-before===(unit==="minute"?60000:unit==="hour"?3600000:86400000);
}
const labelFor:Record<DeviceType,string>={mikrotik:"MikroTik",olt:"OLT",switch:"Switch"};
const shell:React.CSSProperties={background:"var(--nm-panel,#fff)",border:"1px solid var(--nm-line,#dce5f0)",borderRadius:12,padding:12,minWidth:0};
const inputStyle:React.CSSProperties={width:"100%",padding:"10px 11px",minWidth:0,borderRadius:8,border:"1px solid #cbd5e1",background:"#fff",color:"#23344e"};
const buttonStyle:React.CSSProperties={border:"1px solid #cbd5e1",borderRadius:8,padding:"9px 12px",background:"#fff",color:"#173047",cursor:"pointer",fontSize:12,fontWeight:700};

function Graph({points,unit,mode}: {points:Point[];unit:TrafficUnit;mode:Payload["seriesMode"]}){
 const {t}=useUiLanguage();
 const series=useMemo(()=>buildTrafficSeries(points,{
  timestamp:p=>p.source_timestamp,rx:p=>p.rx_bps,tx:p=>p.tx_bps,
  maxGapMs:mode==="raw"?180000:undefined,
  adjacent:mode==="raw"?undefined:(previous,current)=>adjacentBuckets(previous,current,mode),
 }),[points,mode]);
 const data=series.points;
 const peak=(p:typeof data[number],field:"rx"|"tx")=>{
  const value=Number(p.sample[field==="rx"?"peak_rx_bps":"peak_tx_bps"]??p[field]);
  return Number.isFinite(value)&&value>=0?Math.max(value,p[field]):p[field];
 };
 const high=Math.max(1,...data.flatMap(p=>[p.rx,p.tx]));
 const peakRx=Math.max(0,...data.map(p=>peak(p,"rx"))),peakTx=Math.max(0,...data.map(p=>peak(p,"tx")));
 const displayUnit=resolveTrafficUnit(unit,Math.max(high,peakRx,peakTx)),factor=unitFactor[displayUnit];
 const width=780,height=248,pad=65;
 const startTime=series.startTime??0;
 const endTime=Math.max(series.endTime??0,...series.observations.map(p=>{
  const last=parseTrafficTimestamp(p.sample.last_source_timestamp);return Number.isFinite(last)&&last>=p.time?last:p.time;
 }));
 const x=(time:number)=>trafficPointX(time,startTime,endTime,width,pad);
 const y=(v:number)=>height-pad-v/high*(height-2*pad);
 const line=(field:"rx"|"tx")=>data.map(p=>(p.segmentStart?"M":"L")+x(p.time).toFixed(2)+","+y(p[field]).toFixed(2)).join(" ");
 if(!data.length)return <div style={{padding:"24px 10px",textAlign:"center",color:"var(--muted,#64748b)",background:"var(--surface,#fff)",fontSize:13}}>{t("No measured RX/TX traffic for this interface yet. No demo values are plotted.")}</div>;
 const age=Date.now()-data[data.length-1].time;
 const recent=mode==="raw"&&age>=0&&age<=300000&&data[data.length-1].time===series.endTime;
 return <div style={{width:"100%",overflowX:"auto",background:"var(--surface,#fff)",color:"var(--muted,#64748b)",borderRadius:10}}>
  <p style={{fontSize:12,margin:"8px 0"}}>{t(mode!=="raw"?"Recorded historical averages":recent?"Recent recorded observations":"Historical / stale observations")}. {t("Gaps indicate missing observations; they are not measured zero traffic.")}</p>
  <svg viewBox={"0 0 "+width+" "+height} role="img" aria-label={t("Recorded RX and TX graph")} style={{width:"100%",minWidth:290,height:"auto",display:"block"}}>
   {[0,1,2,3,4].map(i=><g key={i}><line x1={pad} y1={pad+i*(height-2*pad)/4} x2={width-pad} y2={pad+i*(height-2*pad)/4} stroke="var(--line,#e2e8f0)"/><text x={2} y={pad+4+i*(height-2*pad)/4} fill="var(--muted,#64748b)" fontSize={10}>{(high*(1-i/4)/factor).toFixed(displayUnit==="bps"?0:2)+" "+displayUnit}</text></g>)}
   <path d={line("rx")} fill="none" stroke={colors.rx} strokeWidth={2.5} strokeLinejoin="round"/>
   <path d={line("tx")} fill="none" stroke={colors.tx} strokeWidth={2.5} strokeLinejoin="round"/>
   {data.map((p,i)=>p.segmentStart||i===data.length-1||data[i+1].segmentStart||i%Math.max(1,Math.ceil(data.length/18))===0?<g key={p.sample.id+"-"+i}>
    <circle cx={x(p.time)} cy={y(p.rx)} r={3} fill={colors.rx}><title>{"RX "+(p.rx/factor).toFixed(2)+" "+displayUnit+" at "+formatTime(p.time)}</title></circle>
    <circle cx={x(p.time)} cy={y(p.tx)} r={3} fill={colors.tx}><title>{"TX "+(p.tx/factor).toFixed(2)+" "+displayUnit+" at "+formatTime(p.time)}</title></circle>
   </g>:null)}
   <text x={pad} y={height-7} fill="var(--muted,#64748b)" fontSize={10}>{formatTime(startTime)}</text>
   <text x={width-pad} y={height-7} textAnchor="end" fill="var(--muted,#64748b)" fontSize={10}>{formatTime(endTime)}</text>
  </svg>
  {mode!=="raw"?<p style={{fontSize:12,color:"var(--muted,#64748b)",margin:"8px 0"}}>Line values are measured {mode==="lifetime_avg"?"time-bucketed (minute/hour/day/month)":mode==="hourly_avg"?"hourly":"daily"} averages (bps); peaks are the highest recorded samples. Missing intervals are not filled or estimated.</p>:null}
  <div style={{display:"flex",gap:16,alignItems:"center",flexWrap:"wrap",fontSize:12,color:"var(--muted,#64748b)"}}><span style={{color:colors.rx,fontWeight:700}}>{t("● RX")}</span><span style={{color:colors.tx,fontWeight:700}}>{t("● TX")}</span><span>{data.reduce((sum,p)=>sum+Number(p.sample.sample_count||1),0).toLocaleString()} actual samples · {data.length} points</span><span>Observed Peak RX {(peakRx/factor).toFixed(2)} {displayUnit}</span><span>Observed Peak TX {(peakTx/factor).toFixed(2)} {displayUnit}</span></div>
 </div>;
}

export default function NetworkTrafficGraphs(){
 const {t}=useUiLanguage();
 const {defaultType}=useLoaderData<typeof loader>();
 const [type,setType]=useState<DeviceType>(defaultType),[deviceId,setDeviceId]=useState(""),[port,setPort]=useState(""),[range,setRange]=useState("day"),[customFrom,setCustomFrom]=useState(bangladeshDate(-30)),[customTo,setCustomTo]=useState(bangladeshDate()),[unit,setUnit]=useState<TrafficUnit>("Auto"),[folderId,setFolderId]=useState(""),[folderName,setFolderName]=useState(""),[manualPort,setManualPort]=useState("");
 const [data,setData]=useState<Payload|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(""),[updated,setUpdated]=useState(""),[reload,setReload]=useState(0),[selectedForCreate,setSelectedForCreate]=useState<string[]>([]),[filterInterfaces,setFilterInterfaces]=useState(""),[shareCustomerCode,setShareCustomerCode]=useState(""),[shareClientEnabled,setShareClientEnabled]=useState(true),[shareStatus,setShareStatus]=useState("");
 useEffect(()=>{let active=true;
  async function load(){try{
    const p=new URLSearchParams({type,range});
    if(range==="custom"){p.set("from",customFrom);p.set("to",customTo);}
    if(deviceId)p.set("device_id",deviceId);if(port||manualPort.trim())p.set("interface",port||manualPort.trim());if(folderId)p.set("folder_id",folderId);
    const r=await fetch("/api/network-traffic-graphs?"+p,{cache:"no-store",headers:{Accept:"application/json"}});
    const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Graph request failed");
    if(active){setData(j);setError("");setUpdated(new Date().toISOString());}
   }catch(e){if(active){setError(e instanceof Error?e.message:"Unable to load graph");setData(null);setUpdated("");}}finally{if(active)setLoading(false);}};
  void load();const timer=window.setInterval(load,["hour","six","day"].includes(range)?30000:300000);return()=>{active=false;window.clearInterval(timer)};
 },[type,deviceId,port,manualPort,range,customFrom,customTo,folderId,reload]);
 // Device and graph selection are explicit (Cacti-style). Never auto-select aggregate.

 const allowed=data?.allowed||(["mikrotik","olt","switch"] as DeviceType[]);
 const devices=data?.devices||[],ports=data?.interfaces||[],folders=data?.folders||[],favorites=data?.favorites||[];
 const selectedFolder=folders.find(f=>String(f.id)===folderId);
 const folderFavorites=favorites.filter(f=>String(f.folder_id)===folderId);
 const selectedDevice=devices.find(d=>String(d.id)===deviceId);
 const hasDevice=Boolean(selectedDevice);
 const selectedPort=port||manualPort.trim();
 const configured=data?.type===type&&data.selectedDeviceId===Number(deviceId)?data.configuredGraphs||[]:[];
 const selectedGraph=configured.find(g=>g.interface_name===selectedPort&&Number(g.enabled)===1);
 const toggleForCreate=(name:string)=>setSelectedForCreate(prev=>prev.includes(name)?prev.filter(v=>v!==name):prev.length<30?[...prev,name]:prev);
 const viewingCurrent=data?.type===type&&data?.selectedDeviceId===Number(deviceId)&&data?.selectedInterface===selectedPort&&data?.range===range&&(range!=="custom"||(data?.from===customFrom&&data?.to===customTo));
 const currentSamples=viewingCurrent&&data?data.samples:[];
 const measured=data?.type===type&&data?.selectedDeviceId===Number(deviceId)?data.measuredInterfaces:[];
 const measuredSet=new Set(measured.map(m=>m.name));
 const aggregate=measured.find(m=>m.name.toLowerCase()==="aggregate");
 const aggregateGraph=configured.find(g=>Number(g.enabled)===1&&g.interface_name===aggregate?.name);
 const changeType=(next:DeviceType)=>{setType(next);setDeviceId("");setPort("");setManualPort("");setFolderId("");setError("");setSelectedForCreate([]);setFilterInterfaces("");};
 const save=async(operation:string,fields:Record<string,unknown>={})=>{
  setShareStatus("");
  setBusy(true);setError("");
  try{const r=await fetch("/api/network-traffic-graphs",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,type,...fields})});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Could not save");setShareStatus(j.message||"Saved successfully");setReload(x=>x+1);return true;}catch(e){setError(e instanceof Error?e.message:"Could not save");return false;}finally{setBusy(false);}
 };
 const addFolder=async()=>{if(!folderName.trim())return;const ok=await save("create_folder",{name:folderName.trim()});if(ok)setFolderName("");};
 const renameFolder=async()=>{if(!selectedFolder)return;const next=window.prompt("Folder name",selectedFolder.name);if(next&&next.trim()&&next.trim()!==selectedFolder.name)await save("rename_folder",{folder_id:selectedFolder.id,name:next.trim()});};
 const deleteFolder=async()=>{if(!selectedFolder)return;if(window.confirm("Delete this folder and its saved graph links?")){const ok=await save("delete_folder",{folder_id:selectedFolder.id});if(ok)setFolderId("");}};
 const pin=async()=>{if(!selectedFolder||!hasDevice||!selectedPort||!selectedGraph)return;await save("pin",{folder_id:selectedFolder.id,device_id:Number(deviceId),interface_name:selectedPort});};
 const openFavorite=(favorite:Favorite)=>{setDeviceId(String(favorite.device_id));setPort(favorite.interface_name);setManualPort("");};
 return <main className="nm-graphs-workspace" data-erp-style="network.graphs.workspace" style={{width:"100%",maxWidth:1360,margin:"auto",display:"grid",gap:12,color:"var(--nm-ink,#173047)"}}>
  <style>{`@media(max-width:760px){.tg-filters{grid-template-columns:repeat(2,minmax(0,1fr))!important}.tg-header h1{font-size:22px!important}.tg-panel{padding:14px!important}.tg-panel button,.tg-panel input,.tg-panel select{font-size:14px!important;min-height:40px!important}}@media(max-width:480px){.tg-filters{grid-template-columns:1fr!important}.tg-header p{font-size:12px!important}}`}</style>
  <header className="tg-header"><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / {t("Network")} / Network Traffic Analytics</div><h1 style={{fontSize:24,margin:"5px 0"}}>{t("Traffic Graph")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{t("MikroTik · Switch · OLT | Interface/port graphs | Permission-scoped, private graph folders")}</p></header>
  <section style={shell}><div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
   {(["mikrotik","switch","olt"] as DeviceType[]).map(item=><button key={item} disabled={data!==null&&!allowed.includes(item)} onClick={()=>changeType(item)} style={{...buttonStyle,background:type===item?"#123b59":"#fff",color:type===item?"#fff":"#173047",opacity:data!==null&&!allowed.includes(item)?0.4:1}}>{labelFor[item]}{data!==null&&!allowed.includes(item)?" · No permission":""}</button>)}
  </div></section>
  <section className="tg-panel" style={shell}><div className="tg-filters" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(165px,1fr))",gap:12}}>
   <label style={{fontSize:12,fontWeight:700}}>{t("Step 1 · Select Device")}<select style={inputStyle} value={deviceId} onChange={e=>{setDeviceId(e.target.value);setPort("");setManualPort("");setSelectedForCreate([]);setFilterInterfaces("");}}><option value="">Select {labelFor[type]}</option>{devices.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("View Interface Graph")}<select style={inputStyle} value={ports.includes(port)?port:""} onChange={e=>{setPort(e.target.value);setManualPort("");}} disabled={!hasDevice||!ports.length}><option value="">{ports.length?"Select interface":"No discovered interfaces"}</option>{ports.map(name=><option key={name} value={name}>{name}{measuredSet.has(name)?" · measured":" · no recent RX/TX"}</option>)}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("Time Range")}<select style={inputStyle} value={range} onChange={e=>setRange(e.target.value)}><option value="hour">{t("Last 1 hour")}</option><option value="six">{t("Last 6 hours")}</option><option value="day">{t("Last 24 hours")}</option><option value="week">{t("Last 7 days")}</option><option value="month">{t("Last 30 days")}</option><option value="quarter">{t("Last 3 months")}</option><option value="half">{t("Last 6 months")}</option><option value="lifetime">{t("Lifetime")}</option><option value="custom">Custom dates (max 1 year)</option></select></label>
   <label style={{fontSize:12,fontWeight:700}}>Unit<select style={inputStyle} value={unit} onChange={e=>setUnit(e.target.value as TrafficUnit)}><option value="Auto">Auto (recommended)</option><option value="bps">bps</option><option value="Kbps">Kbps</option><option value="Mbps">Mbps</option><option value="Gbps">Gbps</option><option value="Tbps">Tbps</option></select></label>
  </div>
  {range==="custom"?<div style={{display:"flex",gap:10,flexWrap:"wrap",marginTop:12}}>
    <label style={{fontSize:12,fontWeight:700}}>From (BDT)<input type="date" value={customFrom} onChange={e=>setCustomFrom(e.target.value)} style={{...inputStyle,maxWidth:180}}/></label>
    <label style={{fontSize:12,fontWeight:700}}>To (BDT)<input type="date" value={customTo} onChange={e=>setCustomTo(e.target.value)} style={{...inputStyle,maxWidth:180}}/></label>
    <p style={{fontSize:12,color:"#64748b",margin:0,alignSelf:"end"}}>{t("Custom dates are limited to 366 calendar days. Missing data is not backfilled.")}</p>
   </div>:null}
  {hasDevice&&!ports.length?<p style={{fontSize:12,color:"#92400e"}}>No interfaces discovered for this {labelFor[type]}. You may save a known port name to a folder below; its graph stays empty until verified traffic samples arrive.</p>:null}

  <p style={{fontSize:12,color:"#64748b",marginBottom:0}}>{t("Live ranges refresh every 30 sec · Long-term/Lifetime every 5 min · Real recorded samples only · Branch/POP-scoped")}</p>
  </section>
  <details className="tg-panel tg-setup" data-erp-style="network.graphs.setup" style={shell}>
   <summary><strong>{t("Add interface graphs")}</strong><span>{selectedForCreate.length?selectedForCreate.length+" selected":t("Discover · select · create")}</span></summary>
   <p style={{fontSize:12,color:"#64748b",margin:"0 0 10px"}}>Cacti-style: select one or more discovered interfaces. A graph is created only after you click Create Selected Graphs. Router-wide aggregate is optional, not automatically selected.</p>
   {!hasDevice?<p style={{fontSize:13,color:"#64748b"}}>{t("Select a device above to discover its available interfaces.")}</p>:<>
    <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:10}}>
     <UnifiedSearchBar placeholder={t("Search interface or port")} value={filterInterfaces} onQuery={value => setFilterInterfaces(value)} />
     <button style={buttonStyle} disabled={!data?.canConfigure} onClick={()=>setSelectedForCreate(ports.filter(n=>n.toLowerCase().includes(filterInterfaces.trim().toLowerCase())).slice(0,30))}>Select visible (max 30)</button>
     <button style={buttonStyle} disabled={!selectedForCreate.length} onClick={()=>setSelectedForCreate([])}>Clear</button>
    </div>
    {ports.length?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:8,maxHeight:320,overflowY:"auto",padding:2}}>
     {ports.filter(n=>n.toLowerCase().includes(filterInterfaces.trim().toLowerCase())).map(name=>{
      const already=configured.find(g=>g.interface_name===name&&Number(g.enabled)===1);
      const isAggregate=name.toLowerCase()==="aggregate";
      return <label key={name} style={{border:"1px solid #dce5f0",borderRadius:9,padding:"11px 10px",display:"flex",gap:9,alignItems:"flex-start",cursor:data?.canConfigure?"pointer":"default",background:selectedForCreate.includes(name)?"#eff6ff":"white"}}>
       <input type="checkbox" style={{height:17,width:17,marginTop:1,flexShrink:0}} checked={selectedForCreate.includes(name)} disabled={!data?.canConfigure} onChange={()=>toggleForCreate(name)}/>
       <span style={{minWidth:0}}><strong style={{display:"block",fontSize:13,overflowWrap:"anywhere"}}>{name}</strong>
        <small style={{display:"block",marginTop:4,color:already?"#0b7951":measuredSet.has(name)?"#0369a1":"#92400e"}}>{already?"Graph configured":isAggregate?"Virtual total · select explicitly":measuredSet.has(name)?"RX/TX samples found":"No RX/TX samples yet"}</small>
       </span>
      </label>;
     })}
    </div>:<p style={{fontSize:12,color:"#92400e"}}>No interface records discovered yet for this device. Connect a verified interface inventory source; no artificial ports are shown.</p>}
    <div style={{display:"flex",gap:9,alignItems:"center",flexWrap:"wrap",marginTop:13}}>
     <span style={{fontSize:12,fontWeight:700}}>{selectedForCreate.length} interfaces selected</span>
     {data?.canConfigure?<button style={{...buttonStyle,background:"#123b59",color:"#fff"}} disabled={busy||!selectedForCreate.length} onClick={async()=>{if(!deviceId)return;const ok=await save("create_graphs",{device_id:Number(deviceId),interfaces:selectedForCreate});if(ok)setSelectedForCreate([]);}}>{busy?"Saving…":"Create Selected Graphs"}</button>:<span style={{fontSize:12,color:"#92400e"}}>{t("Read-only. Ask Admin for Graph Configure permission.")}</span>}
    </div>
   </>}
  </details>
  <section className="tg-panel" style={shell}>
   <h2 style={{fontSize:18,margin:"0 0 8px"}}>{t("Configured Interface Graphs")}</h2>
   <p style={{fontSize:12,color:"#64748b"}}>Each configured graph belongs to its selected device/port. It is visible to authorized Branch/POP staff. Creating a graph does not automatically install or enable a device telemetry collector.</p>
   {!configured.length?<p style={{fontSize:13,color:"#64748b"}}>{t("No graphs configured for this device. Select interfaces above, then Create Selected Graphs.")}</p>:<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(210px,1fr))",gap:9}}>
    {configured.map(graph=><article key={graph.id} style={{border:"1px solid #dce5f0",padding:12,borderRadius:10,background:Number(graph.enabled)===1?"#fff":"#f8fafc"}}>
     <strong style={{display:"block",fontSize:13,overflowWrap:"anywhere"}}>{graph.graph_title}</strong>
     <span style={{display:"block",fontSize:12,margin:"5px 0",color:Number(graph.enabled)!==1?"#64748b":measuredSet.has(graph.interface_name)?"#087443":"#a16207"}}>{Number(graph.enabled)!==1?"Disabled":measuredSet.has(graph.interface_name)?"Measured RX/TX available":"Configured · awaiting collector"}</span>
     <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
      {Number(graph.enabled)===1?<button style={buttonStyle} onClick={()=>{setPort(graph.interface_name);setManualPort("");}}>{t("View Graph")}</button>:null}
      {data?.canConfigure&&Number(graph.enabled)===1?<button style={{...buttonStyle,color:"#a12626"}} disabled={busy} onClick={()=>save("disable_graph",{graph_id:graph.id})}>Disable</button>:null}
      {data?.canShare&&type==="mikrotik"&&Number(graph.enabled)===1?<button style={{...buttonStyle,color:Number(graph.btrc_shared)===1?"#a12626":"#0369a1"}} disabled={busy} onClick={()=>save("share_btrc",{graph_id:graph.id,enabled:Number(graph.btrc_shared)!==1})}>{Number(graph.btrc_shared)===1?"Revoke BTRC":"Share with BTRC"}</button>:null}
     </div>
    </article>)}
   </div>}
  </section>
  {data?.canShare?<section className="tg-panel" style={shell}>
   <h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Client Usage Graph Access")}</h2>
   <p style={{fontSize:12,color:"#64748b",margin:"0 0 10px"}}>Control whether a client can see only their own PPPoE upload/download usage in the Customer Portal. Raw router-interface graphs are never assigned to clients.</p>
   <div style={{display:"flex",gap:8,alignItems:"end",flexWrap:"wrap"}}>
    <label style={{fontSize:12,fontWeight:700,flex:"1 1 175px",maxWidth:300}}>Customer Code<input style={inputStyle} value={shareCustomerCode} onChange={e=>setShareCustomerCode(e.target.value)} maxLength={80} placeholder={t("Exact Customer Code")}/></label>
    <label style={{fontSize:12,fontWeight:700}}>Access<select style={{...inputStyle,minWidth:145}} value={shareClientEnabled?"yes":"no"} onChange={e=>setShareClientEnabled(e.target.value==="yes")}><option value="yes">Enabled</option><option value="no">Disabled</option></select></label>
    <button style={{...buttonStyle,background:"#123b59",color:"white"}} disabled={!shareCustomerCode.trim()||busy} onClick={async()=>{await save("set_client_usage_access",{customer_code:shareCustomerCode.trim(),enabled:shareClientEnabled});}}>{t("Save Client Access")}</button>
   </div>
  </section>:null}
  {shareStatus?<p role="status" style={{...shell,color:"#126b49",borderColor:"#afdfc5"}}>{shareStatus}</p>:null}
  {error?<p role="alert" style={{...shell,borderColor:"#fca5a5",color:"#991b1b"}}>{error}</p>:null}
  <section style={shell}><div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap"}}><h2 style={{fontSize:17,margin:"0 0 10px"}}>{selectedDevice?.name||labelFor[type]} {selectedPort?"— "+selectedPort:"— Select an interface"}</h2>
  {data?.canExport&&hasDevice&&selectedGraph&&currentSamples.length>0&&["csv","json"].map(format=><a key={format} style={{...buttonStyle,display:"inline-block",color:"#0369a1"}} href={"/api/network-traffic-graphs?"+new URLSearchParams({type,device_id:deviceId,interface:selectedPort,range,format,...(range==="custom"?{from:customFrom,to:customTo}:{})})}>{t(format==="csv"?"Export Scoped CSV":"Export Scoped JSON")}</a>)}</div>
   {loading&&!data?<p role="status" style={{fontSize:13,color:"#64748b"}}>{t("Loading discovered devices and graphs…")}</p>:selectedPort&&selectedGraph?<Graph points={currentSamples} unit={unit} mode={data?.seriesMode||"raw"}/>:<p style={{fontSize:13,color:"#64748b"}}>{selectedPort?"This interface does not have an active configured graph yet. Select its checkbox and click Create Selected Graphs above.":"Select a configured interface graph above to view its real RX/TX measurements."}</p>}
   {hasDevice&&selectedPort&&selectedGraph&&viewingCurrent&&!currentSamples.length&&!loading?<div style={{border:"1px solid #f3e3ac",background:"#fffbeb",padding:11,borderRadius:9,fontSize:13,color:"#92400e",marginTop:10}}>
     No recorded RX/TX samples for <strong>{selectedPort}</strong> in this time range. A visible interface or link-state record does not prove throughput is being collected.
     {measuredSet.has(selectedPort)&&range!=="day"?<button onClick={()=>setRange("day")} style={{...buttonStyle,display:"block",marginTop:8}}>{t("Check last 24 hours")}</button>:null}
     {aggregateGraph&&aggregate&&selectedPort!==aggregate.name?<button onClick={()=>{setPort(aggregate.name);setManualPort("");}} style={{...buttonStyle,display:"block",marginTop:8,background:"#edf7ff"}}>{t("View measured Aggregate Graph")}</button>:null}
   </div>:null}
   {hasDevice&&measured.length>0?<div style={{marginTop:14,display:"flex",gap:7,alignItems:"center",flexWrap:"wrap"}}>
    <span style={{fontSize:12,fontWeight:700}}>{t("Configured graphs with recent samples:")}</span>
    {measured.filter(m=>configured.some(g=>Number(g.enabled)===1&&g.interface_name===m.name)).slice(0,12).map(m=><button key={m.name} style={{...buttonStyle,background:selectedPort===m.name?"#123b59":"#eff6ff",color:selectedPort===m.name?"#fff":"#1e4260"}} onClick={()=>{setPort(m.name);setManualPort("");}}>{m.name} ({Number(m.sample_count)} samples)</button>)}
   </div>:null}
   {updated?<p style={{fontSize:11,color:"#94a3b8",margin:"10px 0 0"}}>Last refreshed: {formatTime(updated)} (Bangladesh time)</p>:null}
   {data?.note?<p style={{fontSize:11,color:"#64748b"}}>{data.note}</p>:null}
  </section>
  <section style={shell}><h2 style={{fontSize:17,margin:"0 0 10px"}}>Step 4 · My Graph Folders — {labelFor[type]}</h2><p style={{fontSize:12,color:"#64748b"}}>{t("Folders are private to your staff account. Only authorized device categories and assigned Branch/POP devices are available.")}</p>
   {data?.canManageFolders?<div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:14}}><input style={{...inputStyle,flex:"1 1 175px",maxWidth:340}} placeholder={t("New folder name")} maxLength={80} value={folderName} onChange={e=>setFolderName(e.target.value)}/><button style={buttonStyle} disabled={busy||!folderName.trim()} onClick={addFolder}>{t("+ Create Folder")}</button></div>:<p style={{fontSize:12,color:"#64748b"}}>{t("Read-only graph access. Managing personal folders requires the separate Graph Folder Manage permission.")}</p>}
   <div style={{display:"flex",gap:7,flexWrap:"wrap",marginBottom:14}}><button style={{...buttonStyle,background:!folderId?"#123b59":"#fff",color:!folderId?"#fff":"#173047"}} onClick={()=>setFolderId("")}>{t("All Interfaces")}</button>{folders.map(folder=><button style={{...buttonStyle,background:folderId===String(folder.id)?"#123b59":"#fff",color:folderId===String(folder.id)?"#fff":"#173047"}} key={folder.id} onClick={()=>setFolderId(String(folder.id))}>▣ {folder.name}</button>)}</div>
   {selectedFolder&&data?.canManageFolders?<div style={{display:"flex",flexWrap:"wrap",gap:8,alignItems:"center",marginBottom:12}}><button style={buttonStyle} disabled={busy} onClick={renameFolder}>{t("Rename Folder")}</button><button style={{...buttonStyle,color:"#b91c1c"}} disabled={busy} onClick={deleteFolder}>{t("Delete Folder")}</button><button style={{...buttonStyle,background:"#eef7ff"}} disabled={busy||!hasDevice||!selectedGraph} onClick={pin}>{t("+ Add selected interface Graph")}</button></div>:<p style={{fontSize:12,color:"#64748b"}}>{t("Choose a folder to save interface graphs, or select an interface above to view it.")}</p>}
   {selectedFolder&&(!folderFavorites.length)?<p style={{fontSize:12,color:"#94a3b8"}}>{t("No interface graphs saved here.")}</p>:null}
   {selectedFolder?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:10}}>{folderFavorites.map(favorite=>{
    const device=devices.find(d=>Number(d.id)===Number(favorite.device_id));
    return <article key={favorite.id} style={{border:"1px solid #dce5f0",borderRadius:9,padding:12,minWidth:0}}>
     <strong style={{display:"block",fontSize:13}}>{device?.name||"Device"} / {favorite.interface_name}</strong>
     <p style={{fontSize:11,color:"#64748b"}}>{type==="switch"?"Traffic collector not connected":"Open for measured RX/TX data"}</p>
     <div style={{display:"flex",gap:7}}><button style={buttonStyle} onClick={()=>openFavorite(favorite)}>{t("View Graph")}</button>{data?.canManageFolders?<button style={{...buttonStyle,color:"#b91c1c"}} disabled={busy} onClick={()=>save("unpin",{folder_id:favorite.folder_id,favorite_id:favorite.id})}>Remove</button>:null}</div>
    </article>;
   })}</div>:null}
  </section>
  <footer style={{fontSize:11,color:"#718096"}}>MikroTik graphs: saved per-interface traffic samples. OLT graphs: verified connector interface/PON samples only. Switch graphs: awaiting supported per-port telemetry source. No API-SSL router script, token, scheduler or old traffic history is changed.</footer>
 </main>;
}
