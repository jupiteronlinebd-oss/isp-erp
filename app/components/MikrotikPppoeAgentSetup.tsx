import {useCallback,useEffect,useMemo,useState} from "react";
import {buildPppoeAgentTerminalInstaller,PPPOE_AGENT_SCHEDULER_HOOK} from "../lib/mikrotik-pppoe-agent-template";

type Router={id:number;name:string;is_active:number};
type Agent={router_id:number;router_name:string;is_active:number;webhook_name:string|null;rotated_at:string|null;last_seen_at:string|null;agent_online:number;configured:number;telemetry_router_id:number;linked_inventory_router_id:number|null};
type SetupResult={success?:boolean;agents?:Agent[];telemetry_routers?:{id:number;name:string;is_active:number;mikrotik_router_id:number|null;last_seen_at:string|null;telemetry_online:number}[];unlinked_telemetry?:{id:number;name:string}[];can_link?:boolean;error?:string};
const shell:React.CSSProperties={padding:18,border:"1px solid #dbe5ef",borderRadius:12,background:"#fff"};
const input:React.CSSProperties={width:"100%",padding:"10px 12px",border:"1px solid #cbd5e1",borderRadius:8,background:"#fff",minWidth:0};
const action:React.CSSProperties={padding:"10px 13px",borderRadius:8,border:"1px solid #b6c7d8",fontWeight:700,background:"#f6fafc",cursor:"pointer"};
const PPPoE_READ_ONLY_TERMINAL_CHECKS=":put (\"JupiterBD agent count: \" . [/system script print count-only where name=\"jupiterbd-erp-pppoe-agent\"])\n:put (\"Legacy JOS-ERP count: \" . [/system script print count-only where name=\"JOS-ERP\"])\n:put (\"Total schedulers: \" . [/system scheduler print count-only])";
const read=async(r:Response)=>{const j=await r.json().catch(()=>({})) as Record<string,any>;if(!r.ok||!j.success)throw new Error(String(j.error||"Request failed (HTTP "+r.status+")"));return j;};

export default function MikrotikPppoeAgentSetup({routers,canManage}:{routers:Router[];canManage:boolean}){
 const [payload,setPayload]=useState<SetupResult|null>(null);
 const [selected,setSelected]=useState("");
 const [webhookName,setWebhookName]=useState("JOS-ERP");
 const [inventoryId,setInventoryId]=useState("");
 const [addRouterName,setAddRouterName]=useState("");
 const [addInventoryRouterId,setAddInventoryRouterId]=useState("");
 const [httpsTab,setHttpsTab]=useState<"active"|"archived">("active");
 const [httpsEditId,setHttpsEditId]=useState<number|null>(null);
 const [httpsEditName,setHttpsEditName]=useState("");
 const formatBdTime=(value:string|null)=>{
  if(!value)return "—";
  const str=String(value).trim();
  const normalized=/Z$|[+-]\d{2}:\d{2}$/.test(str)?str:str.replace(" ","T")+"Z";
  const date=new Date(normalized);
  if(Number.isNaN(date.getTime()))return str;
  return new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(date);
 };
 const [newKey,setNewKey]=useState("");
 const [keyRouter,setKeyRouter]=useState(0);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const refresh=useCallback(async()=>{
  const j=await read(await fetch("/api/mikrotik/pppoe-agents",{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}})) as SetupResult;
  setPayload(j);
  setSelected(prev=>prev||String((j.agents||[]).find(a=>a.is_active)?.router_id||""));
 },[]);
 useEffect(()=>{
  let live=true;
  void refresh().catch(e=>{if(live)setError(e instanceof Error?e.message:"Agent setup unavailable");});
  const timer=window.setInterval(()=>{void refresh().catch(()=>{});},30000);
  return()=>{live=false;window.clearInterval(timer);};
 },[refresh]);
 const agent=(payload?.agents||[]).find(a=>String(a.router_id)===selected);
 const agentTelemetry=(payload?.telemetry_routers||[]).find(r=>r.id===agent?.router_id);
 useEffect(()=>{setWebhookName(agent?.webhook_name||"JOS-ERP");setInventoryId("");setNewKey("");setKeyRouter(0);},[agent?.router_id]);
 const installer=useMemo(()=>{
  if(!newKey||Number(selected)!==keyRouter)return "";
  try{return buildPppoeAgentTerminalInstaller(Number(selected),newKey,webhookName);}
  catch{return "";}
 },[newKey,keyRouter,selected,webhookName]);
 const perform=async(operation:"create"|"rotate"|"rename")=>{
  if(!agent||!canManage)return;
  if(operation==="rotate"&&!window.confirm("Rotate ONLY this PPPoE Agent key? The old agent key immediately stops working. Do not proceed until you confirm the old Agent script will not be disrupted. Existing HTTPS telemetry token remains unchanged."))return;
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/mikrotik/pppoe-agents",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({router_id:agent.router_id,webhook_name:webhookName.trim(),operation})}));
   if(operation!=="rename"){setNewKey(String(j.token||""));setKeyRouter(agent.router_id);}
   await refresh();
   setNotice(operation==="rename"?"Webhook Name updated.":operation==="rotate"?"Agent key rotated; the previous agent key no longer works. Install the new script after testing.":"Agent key created. Copy the one-time Terminal installer.");
  }catch(e){setError(e instanceof Error?e.message:"Agent action failed");}
  finally{setBusy(false);}
 };
 const addHttpsRouter=async()=>{
  const name=addRouterName.trim();
  if(!canManage||busy||(!name&&!addInventoryRouterId))return;
  if(!addInventoryRouterId&&!payload?.can_link){setError("Only administrators can add a standalone HTTPS/CGNAT router. Select an existing inventory router.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/network-ingest/routers",{
    method:"POST",credentials:"same-origin",
    headers:{"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify({name,mikrotik_router_id:addInventoryRouterId?Number(addInventoryRouterId):null})
   }));
   const id=Number(j.router?.id);
   if(!Number.isSafeInteger(id)||id<=0)throw new Error("Router registration returned no valid ID");
   await refresh();setSelected(String(id));setAddRouterName("");setAddInventoryRouterId("");
   setNotice(j.already_registered
    ?"This HTTPS router already exists. Selected its saved registration; no credential or scheduler was changed."
    :"New HTTPS/CGNAT router registered. Select it above to configure the PPPoE Agent. No token, RouterOS script or scheduler was changed.");
  }catch(e){setError(e instanceof Error?e.message:"Could not register HTTPS router");}
  finally{setBusy(false);}
 };
 const renameHttpsRouter=async(event:React.FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  if(!canManage||!payload?.can_link||httpsEditId===null||busy)return;
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/network-ingest/routers",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({operation:"rename",router_id:httpsEditId,name:httpsEditName.trim()})}));
   await refresh();setHttpsEditId(null);setNotice(String(j.message||"HTTPS Router name saved."));
  }catch(e){setError(e instanceof Error?e.message:"HTTPS router edit failed");}
  finally{setBusy(false);}
 };
 const changeHttpsArchive=async(id:number,op:"archive"|"restore")=>{
  if(!canManage||!payload?.can_link||busy)return;
  if(op==="archive"&&!window.confirm("Remove (Archive) this UNUSED HTTPS router? Connected routers, telemetry credentials and JOS-ERP agents are protected. Archive is reversible; no token, history or scheduler will be deleted."))return;
  setBusy(true);setError("");setNotice("");
  try{
   const j=await read(await fetch("/api/network-ingest/routers",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({operation:op,router_id:id})}));
   if(op==="archive"&&selected===String(id))setSelected("");
   await refresh();
   setNotice(String(j.message||"Router status updated; no data deleted."));
  }catch(e){setError(e instanceof Error?e.message:"Could not update HTTPS router archive status");}
  finally{setBusy(false);}
 };
 const linkExisting=async()=>{
  if(!agent||!inventoryId||!payload?.can_link)return;
  setBusy(true);setError("");setNotice("");
  try{
   await read(await fetch("/api/network-ingest/routers",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({existing_ingest_router_id:agent.router_id,mikrotik_router_id:Number(inventoryId)})}));
   await refresh();setNotice("Existing telemetry registration linked. The working token and script were not changed.");
  }catch(e){setError(e instanceof Error?e.message:"Could not link existing telemetry router");}
  finally{setBusy(false);}
 };
 const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);setNotice("Copied. Keep the agent key and script confidential.");}catch{setError("Clipboard permission denied. Select and copy the code manually.");}};
 return <section style={shell}>
   <div style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"start",flexWrap:"wrap"}}>
    <div><div style={{fontSize:12,color:"#64748b"}}>MikroTik Server / PPPoE Management</div><h2 style={{fontSize:19,margin:"5px 0"}}>JOS-ERP PPPoE Agent &amp; Webhook</h2><p style={{margin:"5px 0 12px",fontSize:13,color:"#526477",lineHeight:1.5}}>Dedicated outbound HTTPS PPPoE control. Existing MikroTik, telemetry token, 30-second scheduler, billing and customer history remain unchanged.</p></div>
    <button type="button" onClick={()=>void refresh().catch(e=>setError(String(e)))} style={action} disabled={busy}>Refresh Status</button>
   </div>
   {error?<p role="alert" style={{padding:9,background:"#fff1f2",color:"#991b1b",borderRadius:7}}>{error}</p>:null}
   {notice?<p role="status" style={{padding:9,background:"#f1f5f9",color:"#164e63",borderRadius:7}}>{notice}</p>:null}
   {canManage?<div style={{margin:"14px 0",padding:13,border:"1px solid #bdd8ef",background:"#f4f9fd",borderRadius:10}}>
     <strong style={{fontSize:14}}>Add HTTPS / CGNAT Telemetry Router</strong>
     <p style={{fontSize:12,color:"#475569",margin:"6px 0 10px"}}>Register a new private-IP MikroTik without public API-SSL. This does not issue or rotate a telemetry token, install a script, or affect saved routers. Check the existing list first to avoid duplicates.</p>
     <form onSubmit={e=>{e.preventDefault();void addHttpsRouter();}} style={{display:"grid",gap:10,gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",alignItems:"end"}}>
      <label style={{display:"grid",gap:5,fontSize:13,fontWeight:700}}>New HTTPS Router Name
       <input style={input} value={addRouterName} onChange={e=>setAddRouterName(e.target.value)} placeholder="e.g. New-POP-MikroTik" maxLength={80} required={!addInventoryRouterId} disabled={busy}/>
      </label>
      <label style={{display:"grid",gap:5,fontSize:13,fontWeight:700}}>Link Existing Inventory Router (optional)
       <select style={input} value={addInventoryRouterId} onChange={e=>setAddInventoryRouterId(e.target.value)} disabled={busy}>
        <option value="">Standalone HTTPS / CGNAT Router</option>
        {routers.filter(r=>r.is_active).map(r=><option key={r.id} value={r.id}>{r.name} (#{r.id})</option>)}
       </select>
      </label>
      <button type="submit" style={{...action,background:"#1e415c",color:"white"}} disabled={busy||(!addRouterName.trim()&&!addInventoryRouterId)||(!addInventoryRouterId&&!payload?.can_link)}>{busy?"Working…":"Add HTTPS Router"}</button>
     </form>
     {!payload?.can_link?<p style={{fontSize:12,color:"#92400e",margin:"9px 0 0"}}>Standalone HTTPS router registration requires Administrator permission. Scoped users can select an existing inventory router.</p>:null}
     <p style={{fontSize:12,color:"#475569",margin:"9px 0 0"}}>For a new telemetry sender token, use <a href="/network" style={{color:"#0369a1"}}>Network → HTTPS Telemetry Setup</a>. Existing tokens are never automatically rotated.</p>
    </div>:null}
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(230px,1fr))",gap:12}}>
    <label style={{display:"grid",gap:5,fontSize:13,fontWeight:700}}>Registered MikroTik
     <select style={input} value={selected} onChange={e=>{setSelected(e.target.value);setNewKey("");setKeyRouter(0);setError("");setNotice("");}}>
      <option value="">Select router</option>
      {(payload?.agents||[]).map(r=><option key={r.router_id} value={r.router_id}>{r.router_name}</option>)}
     </select></label>
    <label style={{display:"grid",gap:5,fontSize:13,fontWeight:700}}>Webhook Name
      <input style={input} value={webhookName} maxLength={60} onChange={e=>setWebhookName(e.target.value)} placeholder="JOS-ERP" disabled={!agent||!canManage}/>
    </label>
   </div>
   {!payload&&!error?<p style={{fontSize:12,color:"#64748b"}}>Checking saved router and agent settings...</p>:null}
   {payload&&!payload.agents?.length?<p style={{fontSize:13,color:"#9a3412"}}>No active HTTPS/CGNAT router registered. Add a new one using the form above, or check for an existing registration before creating duplicates.</p>:null}
   {payload?.telemetry_routers?.length?<div style={{marginTop:10,padding:11,border:"1px solid #cbd5e1",borderRadius:8,background:"#f8fafc"}}>
     <strong style={{fontSize:13}}>Existing HTTPS / CGNAT Router Registrations</strong>
     <div role="group" aria-label="HTTPS router status" style={{display:"flex",gap:8,margin:"10px 0",flexWrap:"wrap"}}>
      <button type="button" style={{...action,background:httpsTab==="active"?"#1e415c":"#e5e7eb",color:httpsTab==="active"?"#fff":"#334155"}} onClick={()=>setHttpsTab("active")}>Active ({(payload.telemetry_routers||[]).filter(r=>r.is_active===1).length})</button>
      <button type="button" style={{...action,background:httpsTab==="archived"?"#1e415c":"#e5e7eb",color:httpsTab==="archived"?"#fff":"#334155"}} onClick={()=>setHttpsTab("archived")}>Archived ({(payload.telemetry_routers||[]).filter(r=>r.is_active!==1).length})</button>
     </div>
     <p style={{fontSize:12,margin:"5px 0 8px",color:"#475569"}}>These are previously registered telemetry routers. They are not the same as the public API-SSL inventory; no duplicate router is created here.</p>
     <div style={{display:"grid",gap:7}}>{payload.telemetry_routers.filter(t=>httpsTab==="active"?t.is_active===1:t.is_active!==1).map(t=><div key={t.id} style={{display:"flex",gap:10,flexWrap:"wrap",fontSize:12,borderTop:"1px solid #e2e8f0",paddingTop:7}}>
       <strong>{t.name} (#{t.id})</strong>
       <span style={{color:t.is_active===1?(t.telemetry_online?"#087443":"#b42318"):"#64748b",fontWeight:700}}>{t.is_active!==1?"Archived":t.last_seen_at?(t.telemetry_online?"Online":"Offline"):"No heartbeat"}</span>
       <span>Inventory: {t.mikrotik_router_id?"Linked #"+t.mikrotik_router_id:"Not linked"}</span>
       <span>Last HTTPS: {formatBdTime(t.last_seen_at)}</span>
       {canManage&&payload?.can_link?<button type="button" style={{...action,padding:"4px 8px",fontSize:11,color:"#226a97"}} disabled={busy} onClick={()=>{setHttpsEditId(t.id);setHttpsEditName(t.name);}}>Edit</button>:null}
       {canManage&&payload?.can_link?<button type="button" title={t.is_active?"Archive unused HTTPS router. Linked, credentialed and previously active routers are protected.":"Restore archived HTTPS router"} disabled={busy} style={{...action,padding:"4px 8px",fontSize:11,color:t.is_active?"#9f1239":"#15803d"}} onClick={()=>void changeHttpsArchive(t.id,t.is_active?"archive":"restore")}>{t.is_active?"Remove (Archive)":"Restore"}</button>:null}
     </div>)}</div>
     {payload.telemetry_routers.filter(t=>httpsTab==="active"?t.is_active===1:t.is_active!==1).length===0?<p style={{fontSize:12,color:"#64748b"}}>No {httpsTab} HTTPS routers.</p>:null}
     {httpsEditId!==null&&canManage?<form onSubmit={renameHttpsRouter} style={{display:"flex",alignItems:"end",gap:9,flexWrap:"wrap",marginTop:12,padding:10,border:"1px solid #cbd5e1",borderRadius:8}}>
      <label style={{fontSize:13,fontWeight:700,display:"grid",gap:5}}>Edit HTTPS Router Name<input style={{...input,maxWidth:310}} value={httpsEditName} onChange={e=>setHttpsEditName(e.target.value)} required maxLength={80}/></label>
      <button type="submit" style={action} disabled={busy}>Save Edit</button><button type="button" style={action} onClick={()=>setHttpsEditId(null)}>Cancel</button>
      <p style={{margin:0,width:"100%",fontSize:12,color:"#475569"}}>Edits the saved display name only. Telemetry token, PPPoE Agent, RouterOS script, scheduler and customer mappings are preserved.</p>
     </form>:null}
   </div>:null}
   {agent?<div style={{marginTop:14,display:"grid",gap:10}}>
    <div style={{display:"flex",flexWrap:"wrap",gap:12,fontSize:12,color:"#425466"}}>
      <span><b>Agent key:</b> {agent.configured?"Stored as hash; not proof of connection":"Not provisioned"}</span>
      <span><b>HTTPS router:</b> #{agent.telemetry_router_id}</span><span><b>PPPoE inventory mapping:</b> {agent.linked_inventory_router_id?"Linked #"+agent.linked_inventory_router_id:"Not linked"}</span>
      <span><b>Last authenticated agent check-in:</b> {formatBdTime(agent.last_seen_at)}</span>
    </div>
    <div style={{display:"grid",gap:7,padding:12,border:"1px solid #cbd5e1",borderRadius:9,background:"#f8fafc",fontSize:12}}>
      <div style={{display:"flex",gap:14,flexWrap:"wrap",alignItems:"center"}}>
       <strong style={{color:agent.configured?(agent.agent_online===1?"#087443":"#b42318"):"#64748b"}}>
        PPPoE Agent: {!agent.configured?"Not provisioned":agent.agent_online===1?"Authenticated heartbeat online":agent.last_seen_at?"Offline / last check-in stale":"Never checked in"}
       </strong>
       <span><b>HTTPS Telemetry:</b> {agentTelemetry?.telemetry_online===1?"Online (independent)":agentTelemetry?"Offline / stale":"Status unavailable"}</span>
      </div>
      {agent.configured&&agent.agent_online!==1?<p style={{margin:0,color:"#92400e"}}>
       An agent key exists in ERP, but no recent authenticated RouterOS PPPoE Agent request was received. HTTPS Telemetry may still be online. Possible causes: PPPoE script was never installed or scheduled, HTTPS fetch failed, or its saved key does not match. ERP cannot infer which without inspecting the router. Pending customer ON/OFF is not proof of successful sync.
      </p>:agent.agent_online===1?<p style={{margin:0,color:"#475569"}}>
       The PPPoE Agent checked in recently. This confirms authentication only; individual customer ON/OFF commands still require a successful RouterOS ACK.
      </p>:<p style={{margin:0,color:"#475569"}}>Create an agent key only when preparing a reviewed RouterOS installation. No router script is installed automatically.</p>}
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
       <span><b>Agent endpoint:</b> <code>/api/mikrotik/pppoe-agents/{agent.router_id}/commands</code></span>
       <button type="button" style={{...action,fontSize:11,padding:"5px 9px"}} onClick={()=>void copy("/system script print count-only where name=\"jupiterbd-erp-pppoe-agent\"")}>Copy read-only RouterOS script check</button>
      </div>
      <p style={{margin:0,color:"#64748b"}}>This check counts the script without exposing its token. Do not rotate a working key, overwrite an existing script, or add a second scheduler to resolve a missing check-in.</p>
    </div>
    <div style={{display:"grid",gap:9,padding:12,border:"1px solid #cbd5e1",borderRadius:9,background:"#fff",fontSize:12}}>
      <strong style={{fontSize:14}}>ERP-side PPPoE Agent Preflight</strong>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <span style={{fontWeight:600,color:agentTelemetry?.telemetry_online===1?"#087443":"#9a6700"}}>HTTPS telemetry: {agentTelemetry?.telemetry_online===1?"Online":"Not confirmed"}</span>
        <span style={{fontWeight:600,color:agent.linked_inventory_router_id?"#087443":"#9a6700"}}>Router mapping: {agent.linked_inventory_router_id?"Linked #"+agent.linked_inventory_router_id:"Needs exact link"}</span>
        <span style={{fontWeight:600,color:agent.configured?"#087443":"#9a6700"}}>PPPoE key: {agent.configured?"Hashed in ERP":"Missing"}</span>
        <span style={{fontWeight:600,color:agent.agent_online===1?"#087443":"#9a6700"}}>Agent check-in: {agent.agent_online===1?"Recent":"Not verified"}</span>
      </div>
      {agent.configured&&agent.last_seen_at===null?<p style={{margin:0,color:"#92400e"}}>ERP-side registration exists but RouterOS PPPoE Agent has never authenticated. The key cannot be recovered from its secure hash. Do not press Rotate until you have first checked existing RouterOS scripts.</p>:null}
      <p style={{margin:0}}>Do this once in the JOS-R5 RouterOS Terminal. These commands only count scripts/schedulers and do not reveal credentials, disable PPPoE users or change connectivity.</p>
      <button type="button" style={{...action,justifySelf:"start",padding:"7px 10px"}} onClick={()=>void copy(PPPoE_READ_ONLY_TERMINAL_CHECKS)}>Copy 3 read-only RouterOS checks</button>
      <code style={{display:"block",whiteSpace:"pre-wrap",fontSize:11,padding:9,borderRadius:7,background:"#f1f5f9",overflowWrap:"anywhere"}}>{PPPoE_READ_ONLY_TERMINAL_CHECKS}</code>
      <p style={{margin:0,color:"#475569"}}><strong>If either script count is nonzero:</strong> do not install/overwrite or rotate any key. Verify the existing scheduler hook without sharing its token. <strong>If both counts are zero:</strong> the PPPoE Agent is not installed under either known name; a new one-time installer requires an explicitly approved PPPoE-only key rotation. Never add a second 30-second scheduler.</p>
      <p style={{margin:0,color:"#475569"}}>After an authenticated check-in, verify ONE disposable test PPPoE account's actual router-applied ON/OFF ACK before enabling automatic sync for existing customers.</p>
    </div>
    {canManage?<div style={{display:"flex",gap:9,flexWrap:"wrap"}}>
      <button type="button" style={action} disabled={busy||!agent.configured||webhookName===agent.webhook_name} onClick={()=>void perform("rename")}>Save Webhook Name</button>
      <button type="button" style={{...action,background:"#1e415c",color:"#fff"}} disabled={busy||Boolean(agent.configured)} onClick={()=>void perform("create")}>Generate Agent Key</button>
      <button type="button" style={{...action,borderColor:"#d97706",color:"#92400e"}} disabled={busy||!agent.configured} onClick={()=>void perform("rotate")}>Rotate Agent Key</button>
    </div>:<p style={{fontSize:12,color:"#64748b"}}>Read-only mode. MikroTik management permission is required to issue or rotate an agent key.</p>}
    {agent.configured?<p style={{fontSize:12,color:"#92400e",margin:0}}>Existing key cannot be displayed again. Rotating invalidates the old PPPoE agent key immediately; it does not rotate the telemetry key. Run the new agent only after validating a test PPPoE account.</p>:null}
    {!agent.linked_inventory_router_id?<div style={{border:"1px solid #fcd34d",borderRadius:9,padding:12,background:"#fffdf3"}}>
      <strong style={{fontSize:13}}>PPPoE customer mapping still required for automatic ON/OFF</strong>
      <p style={{fontSize:12,margin:"5px 0 8px"}}>Agent Key and Installer work with this existing HTTPS router. PPPoE commands remain Pending until the router has an explicit matching inventory/Customer mapping. Link only the real corresponding inventory record; do not guess or create a duplicate.</p>
      {payload?.can_link?<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
       <select aria-label="Existing API-SSL inventory router" style={{...input,maxWidth:320}} value={inventoryId} onChange={e=>setInventoryId(e.target.value)}><option value="">Choose exact existing inventory router</option>{routers.filter(r=>r.is_active).map(r=><option key={r.id} value={r.id}>{r.name} (#{r.id})</option>)}</select>
       <button type="button" style={action} disabled={busy||!inventoryId} onClick={()=>void linkExisting()}>Link Exact Router</button>
      </div>:<p style={{fontSize:12}}>An administrator must link the HTTPS router to the correct existing inventory record.</p>}
    </div>:null}
    {installer?<div style={{background:"#f8fafc",border:"1px solid #dbe5ef",padding:13,borderRadius:9,display:"grid",gap:9}}>
      <div style={{display:"flex",flexWrap:"wrap",gap:8,justifyContent:"space-between",alignItems:"center"}}><strong style={{fontSize:13}}>One-time Terminal Installer (RouterOS 7.24+)</strong><button style={action} type="button" onClick={()=>void copy(installer)}>Copy Terminal Installer</button></div>
      <p style={{fontSize:12,margin:0}}>This safely creates <code>jupiterbd-erp-pppoe-agent</code> without replacing an existing script or scheduler. If an older agent already exists, it intentionally refuses to overwrite it.</p>
      <textarea readOnly aria-label="One-time MikroTik terminal installer" value={installer} rows={7} style={{width:"100%",boxSizing:"border-box",resize:"vertical",fontSize:11,fontFamily:"monospace",border:"1px solid #cbd5e1",borderRadius:7,padding:9,background:"#0f172a",color:"#e2e8f0"}}/>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}><strong style={{fontSize:12}}>Existing 30s sender hook:</strong><code>{PPPOE_AGENT_SCHEDULER_HOOK}</code><button type="button" style={action} onClick={()=>void copy(PPPOE_AGENT_SCHEDULER_HOOK)}>Copy Hook</button></div>
      <p style={{fontSize:12,color:"#92400e",margin:0}}>Production safety: verify script execution on a test PPPoE account, then add the hook to the existing scheduled sender script. No new Scheduler. Keys and installer disappear from this page after a reload.</p>
    </div>:null}
   </div>:null}
 </section>;
}
