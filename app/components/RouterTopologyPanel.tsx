import { UnifiedSearchBar } from "./UnifiedSearchBar";
import { useState } from "react";
import { Link } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import "./router-topology-panel.css";

type Router={id:number;name:string;connection_mode:string;last_seen_at:string|null;last_discovery_at:string|null};
type Device={id:number;name:string;device_type:string;vendor:string|null;model:string|null;status:string};
type LinkRow={device_id:number;router_id:number};
type LegacyRow={device_id:number;mikrotik_router_id:number|null};
type Observation={device_id:number|null;router_id:number;local_interface:string|null;last_seen_at:string;match_basis:string};
type Inferred={device_id:number;router_id:number;customer_count:number};
type Props={routers:Router[];registered:Device[];deviceLinks:LinkRow[];assigned:LegacyRow[];observations:Observation[];inferred:Inferred[];canViewNms?:boolean};
type Evidence="observed"|"assigned"|"inferred";
export type TopologyRow={device:Device;evidence:Evidence;port:string|null;portConflict:boolean;lastSeen:string|null;customers:number|null};

export function buildRouterTopology(props:Props,routerId:number,now=Date.now()):TopologyRow[]{
  if(!props.routers.some(router=>router.id===routerId))return [];
  const out:TopologyRow[]=[];
  for(const device of props.registered){
    // Only reuse server-scoped rows. An observed neighbor, an administrative
    // assignment and customer-derived inference are intentionally distinct.
    const observed=props.observations.filter(o=>o.device_id===device.id&&o.router_id===routerId);
    const explicit=props.deviceLinks.some(o=>o.device_id===device.id&&o.router_id===routerId)||props.assigned.some(o=>o.device_id===device.id&&o.mikrotik_router_id===routerId);
    const inferred=props.inferred.find(o=>o.device_id===device.id&&o.router_id===routerId);
    if(!observed.length&&!explicit&&!inferred)continue;
    const sorted=observed.filter(o=>Number.isFinite(observationTime(o.last_seen_at))&&observationTime(o.last_seen_at)<=now)
      .sort((a,b)=>observationTime(b.last_seen_at)-observationTime(a.last_seen_at));
    const current=sorted.filter(o=>isRecent(o.last_seen_at,now));
    const ports=Array.from(new Set(current.map(o=>o.local_interface?.trim()).filter(Boolean)));
    out.push({device,evidence:observed.length?"observed":explicit?"assigned":"inferred",port:ports.length===1?ports[0]??null:null,portConflict:ports.length>1,lastSeen:sorted[0]?.last_seen_at??null,customers:inferred?.customer_count??null});
  }
  return out.sort((a,b)=>a.device.name.localeCompare(b.device.name));
}
function observationTime(value:string|null){
  if(!value)return NaN;
  const raw=value.trim().replace(" ","T");
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)?raw:raw+"Z");
}
function isRecent(value:string|null,now=Date.now()){
  const age=now-observationTime(value);
  return Number.isFinite(age)&&age>=0&&age<=15*60*1000;
}
const statusText=(e:TopologyRow)=>e.evidence==="observed"?(e.portConflict?"Conflicting router ports":isRecent(e.lastSeen)?"Recent neighbor":e.lastSeen?"Older observation":"Unknown"):e.evidence==="assigned"?"Assigned (not verified)":"Customer-inferred";
function DeviceFace({kind}:{kind:string}){
  return <svg className="rtp-device-face" aria-hidden="true" viewBox="0 0 142 35">
    <path d="M1 8 11 1H131L141 8" fill="#98adbd" stroke="#8199ab"/>
    <rect x="1" y="8" width="140" height="25" rx="3" fill="#dce5ed" stroke="#91a7b9"/>
    <rect x="7" y="15" width="16" height="12" rx="2" fill="#516e85"/><text x="15" y="23.5" fontSize="6" fill="#fff" textAnchor="middle">{kind==="olt"?"OLT":"SW"}</text>
    {Array.from({length:kind==="olt"?8:12},(_,index)=><g key={index}><rect x={30+(index%(kind==="olt"?8:6))*(kind==="olt"?13:17)} y={kind==="olt"?14:12+Math.floor(index/6)*10} width={kind==="olt"?10:13} height={kind==="olt"?13:8} rx="1" fill="#263c50"/><path d={kind==="olt"?"M"+(32+index*13)+" 16h6":"M"+(32+(index%6)*17)+" "+(14+Math.floor(index/6)*10)+"h9"} stroke="#a4b6c4" strokeWidth=".8"/></g>)}
  </svg>;
}
function DeviceNode({row,t}:{row:TopologyRow;t:(value:string)=>string}){
 const color=row.evidence==="observed"&&isRecent(row.lastSeen)?"recent":row.evidence==="observed"?"stale":row.evidence;
 return <div className={"rtp-node rtp-evidence-"+color}>
   <DeviceFace kind={row.device.device_type}/><strong title={row.device.name}>{row.device.name}</strong>{row.device.device_type==="switch"&&<Link to={"/network/switch/"+row.device.id} className="rtp-link">{t("Switch port status")} ↗</Link>}
   <span className="rtp-node-meta">{[row.device.vendor,row.device.model].filter(Boolean).join(" / ")||row.device.device_type.toUpperCase()}</span>
   <span className="rtp-node-evidence">{t(statusText(row))}{row.port?" · "+row.port:""}</span>
 </div>;
}
export default function RouterTopologyPanel(props:Props){
 const {t}=useUiLanguage();
 const [selected,setSelected]=useState("");
 const [search,setSearch]=useState("");
 const [kind,setKind]=useState("all");
 const [evidence,setEvidence]=useState("all");
 const [showPorts,setShowPorts]=useState(true);
 const [showDetails,setShowDetails]=useState(true);
 const router=props.routers.find(r=>String(r.id)===selected)||props.routers[0];
 const rows=router?buildRouterTopology(props,router.id):[];
 const visible=rows.filter(row=>(kind==="all"||row.device.device_type===kind)&&(evidence==="all"||row.evidence===evidence)&&(!search.trim()||[row.device.name,row.device.vendor,row.device.model,row.port].some(value=>String(value??"").toLowerCase().includes(search.trim().toLowerCase()))));
 const olts=visible.filter(row=>row.device.device_type==="olt"),switches=visible.filter(row=>row.device.device_type==="switch");
 return <section className="rtp" id="router-topology" data-section-key="router-evidence-topology">
  <header className="rtp-header"><div><h1>{t("Router Network Topology")}</h1><p>{t("Recorded device relationships · no inferred physical path is presented as verified.")}</p></div><label className="rtp-router-select"><span>{t("MikroTik Router")}</span><select value={router?String(router.id):""} onChange={e=>setSelected(e.target.value)} disabled={!props.routers.length}><option value="" disabled>{t("Select router")}</option>{props.routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label></header>
  {!router?<div className="rtp-empty">{t("No scoped active router is available.")}</div>:<>
  <div className="rtp-grid">
   <aside className="rtp-filter"><h3>{t("Resource Filters")}</h3><label>{t("Search devices / ports")}<UnifiedSearchBar value={search} onQuery={value => setSearch(value)} placeholder={t("Device, model or port")} /></label><label>{t("Device type")}<select value={kind} onChange={e=>setKind(e.target.value)}><option value="all">{t("All devices")}</option><option value="olt">OLT</option><option value="switch">{t("Switch")}</option></select></label><label>{t("Relationship evidence")}<select value={evidence} onChange={e=>setEvidence(e.target.value)}><option value="all">{t("All evidence")}</option><option value="observed">{t("Neighbor observed")}</option><option value="assigned">{t("Assigned")}</option><option value="inferred">{t("Customer-inferred")}</option></select></label><button type="button" onClick={()=>{setSearch("");setKind("all");setEvidence("all")}}>{t("Clear filters")}</button><small>{t("VLAN, ONU optical power and physical port-to-port paths require their own verified observations.")}</small></aside>
   <div className="rtp-map">
    <div className="rtp-map-bar"><strong>{t("Logical relationship view")}</strong><span>{visible.length} / {rows.length} {t("linked devices")}</span></div>
    <div className="rtp-canvas-scroll"><div className="rtp-canvas">
     <div className="rtp-side rtp-left"><h4>OLT · FTTH</h4>{olts.length?olts.map(row=><DeviceNode key={row.device.id} row={row} t={t}/>):<div className="rtp-none">{t("No matching linked OLT")}</div>}</div>
     <div className="rtp-core"><span className="rtp-core-kicker">MIKROTIK</span><div className="rtp-core-icon"><svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="9" fill="#225d80"/><path d="M32 12v40M12 32h40M25 19l7-7 7 7M25 45l7 7 7-7M19 25l-7 7 7 7M45 25l7 7-7 7" fill="none" stroke="#dbeef9" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/></svg></div><strong>{router.name}</strong><small>{router.connection_mode||"—"}</small><div className="rtp-core-status">{router.last_discovery_at?t(isRecent(router.last_discovery_at)?"Recent discovery report":"Older discovery report"):t("No discovery report")}</div></div>
     <div className="rtp-side rtp-right"><h4>{t("Managed switches")}</h4>{switches.length?switches.map(row=><DeviceNode key={row.device.id} row={row} t={t}/>):<div className="rtp-none">{t("No matching linked switch")}</div>}</div>
    </div></div>
    <div className="rtp-legend"><span className="rtp-key recent">{t("Recent neighbor evidence")}</span><span className="rtp-key stale">{t("Older observation")}</span><span className="rtp-key assigned">{t("Assigned / inferred")}</span><span>{t("Not live port status")}</span></div>
   </div>
   <aside className="rtp-filter rtp-info"><h3>{t("View & Data Settings")}</h3><dl><div><dt>OLT</dt><dd>{olts.length}</dd></div><div><dt>{t("Switches")}</dt><dd>{switches.length}</dd></div><div><dt>{t("Recent neighbors")}</dt><dd>{visible.filter(r=>r.evidence==="observed"&&isRecent(r.lastSeen)).length}</dd></div></dl><label className="rtp-checkbox"><input type="checkbox" checked={showPorts} onChange={e=>setShowPorts(e.target.checked)}/>{t("Show router port column")}</label><label className="rtp-checkbox"><input type="checkbox" checked={showDetails} onChange={e=>setShowDetails(e.target.checked)}/>{t("Show evidence details")}</label>{props.canViewNms&&<Link to="/network/nms" className="rtp-link">{t("NMS / FTTH details")} ↗</Link>}<small>{t("Existing permission and Branch / POP scope applies.")}</small></aside>
  </div>
  <div className="rtp-table-wrap"><table><thead><tr><th>{t("Device")}</th><th>{t("Type")}</th>{showPorts&&<th>{t("Router port")}</th>}<th>{t("Relationship")}</th>{showDetails&&<><th>{t("Observed at (UTC)")}</th><th>{t("Mapped customer count")}</th></>}</tr></thead><tbody>{visible.map(row=><tr key={row.device.id}><td><strong>{row.device.name}</strong></td><td>{row.device.device_type.toUpperCase()}</td>{showPorts&&<td>{row.portConflict?t("Conflicting router ports"):row.port||"—"}</td>}<td>{t(statusText(row))}</td>{showDetails&&<><td>{row.lastSeen||"—"}</td><td>{row.customers??"—"}</td></>}</tr>)}{!visible.length&&<tr><td colSpan={3+Number(showPorts)+2*Number(showDetails)}>{t("No matching relationship evidence.")}</td></tr>}</tbody></table></div>
  </>}
 </section>
}
