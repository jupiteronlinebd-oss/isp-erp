import {useEffect,useId,useRef,useState} from "react";

type State={configured:boolean;reason:string;expected_version:string|null;collector_sources:string[];linked_device_id:number|null;settings_href:string;
 profile:{source:"router"|"nms";name:string;device_id:number|null;host:string;port:number;version:"v2c"|"v3";access:"private"|"dst_nat";revision:string}|null};
export default function RouterSnmpInstallSettings({routerId,onAvailabilityChange}:{routerId:number;onAvailabilityChange?:(ready:boolean)=>void}){
 const [state,setState]=useState<State|null>(null),[sources,setSources]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const [refresh,setRefresh]=useState(0),fieldId=useId();
 const sequence=useRef(0);
 const endpoint="/api/mikrotik/routers/"+routerId+"/snmp-install";
 useEffect(()=>{
  const edited=sources.split(/[\n,]/).map(s=>s.trim()).filter(Boolean).join("\n");
  onAvailabilityChange?.(!!state?.configured&&!busy&&edited===state.collector_sources.join("\n"));
 },[state,sources,busy,onAvailabilityChange]);
 useEffect(()=>{
  const controller=new AbortController(),current=++sequence.current;setState(null);setNotice("");setSources("");setBusy(false);
  void fetch(endpoint,{credentials:"same-origin",cache:"no-store",signal:controller.signal}).then(async r=>{
   const value=await r.json() as State&{error?:string};
   if(!r.ok||!Array.isArray(value.collector_sources)||typeof value.configured!=="boolean")throw Error(value.error||"SNMP installer settings unavailable.");
   if(!controller.signal.aborted&&sequence.current===current){setState(value);setSources(value.collector_sources.join("\n"));}
  }).catch(e=>{if(!controller.signal.aborted)setNotice(e instanceof Error?e.message:"SNMP installer settings unavailable.");});
  return()=>{controller.abort();++sequence.current;};
 },[endpoint,refresh]);
 async function save(enabled:boolean){
  if(!state?.profile||busy)return;const current=sequence.current;setBusy(true);setNotice("");
  try{
   const r=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled,expected_version:state.expected_version,profile_revision:state.profile.revision,collector_sources:sources.split(/[\n,]/).map(s=>s.trim()).filter(Boolean)})});
   const value=await r.json() as State&{error?:string;message?:string};
   if(!r.ok)throw Error(value.error||"SNMP source settings could not be saved.");
   if(current===sequence.current){setState(value);setSources(value.collector_sources.join("\n"));setNotice(value.message||"SNMP source restriction saved.");}
  }catch(e){if(current===sequence.current)setNotice(e instanceof Error?e.message:"SNMP source settings could not be saved.");}finally{if(current===sequence.current)setBusy(false)}
 }
 return <section data-section-key="router-snmp-install" data-ui-key="router-snmp-install" style={{border:"1px solid var(--erp-border,#d5e0e8)",borderRadius:8,padding:12,marginTop:12,color:"var(--erp-text,#203348)",background:"var(--erp-card,#fff)"}}>
  <h3>SNMP in the one-line installer</h3>
  <p>The installer uses this router's saved read-only profile and the collector source addresses below. It adds no monitoring script. Oracle connectivity is verified after installation.</p>
  {!state?<><p role="status">{notice||"Loading the saved SNMP profile…"}</p>{notice&&<button type="button" onClick={()=>setRefresh(v=>v+1)}>Reload settings</button>}</>:<>
   <p role="status">{state.reason}</p>
   {state.profile&&<dl style={{display:"grid",gridTemplateColumns:"minmax(7rem,1fr) minmax(0,2fr)",gap:6}}>
    <dt>Saved device</dt><dd style={{margin:0,overflowWrap:"anywhere"}}>{state.profile.name}</dd>
    <dt>Protocol / path</dt><dd style={{margin:0}}>{state.profile.version==="v3"?"SNMPv3 authPriv":"SNMPv2c"} · {state.profile.access==="private"?"Private / VPN / LAN":"Public DST-NAT"}</dd>
    <dt>Collector target</dt><dd style={{margin:0,overflowWrap:"anywhere"}}>{state.profile.host}:{state.profile.port}</dd>
   </dl>}
   <a href={state.settings_href}>Open the saved device SNMP connection settings</a>
   {state.configured&&<> · <a href={"/network/olt-switch?device=router:"+routerId}>Configure Oracle polling and verify a live read</a></>}
   {state.profile&&<form onSubmit={e=>{e.preventDefault();void save(true)}}><fieldset disabled={busy} style={{border:0,padding:0,marginTop:12}}>
    <label htmlFor={fieldId}>Allowed collector source IPv4 CIDRs</label>
    <textarea id={fieldId} name="router_snmp_collector_sources" value={sources} onChange={e=>setSources(e.target.value)} required rows={3} maxLength={768} autoComplete="off" spellCheck={false} style={{display:"block",width:"100%",boxSizing:"border-box",resize:"vertical",padding:8,color:"inherit",background:"var(--erp-card,#fff)",border:"1px solid var(--erp-border,#d5e0e8)",borderRadius:6}}/>
    <small>{state.profile.access==="private"?"Enter the approved private or VPN source network, one CIDR per line. Use /32 for a single collector.":"Enter each collector's public source IPv4 with /32, one per line. SNMPv3 authPriv is required."}</small>
    <p>When SNMP is off, the untouched factory-default public read access is disabled before activation. Customized communities are preserved; an unreviewed accessible community stops installation before changes. Router NAT and firewall settings remain operator-managed.</p>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="submit">{busy?"Saving…":"Save collector sources"}</button>{state.configured&&<button type="button" onClick={()=>void save(false)}>Exclude SNMP from future installers</button>}</div>
   </fieldset></form>}
   {notice&&<p role="status">{notice}</p>}
  </>}
 </section>;
}
