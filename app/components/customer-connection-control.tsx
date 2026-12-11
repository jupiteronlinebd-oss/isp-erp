import { useEffect, useRef, useState, type ReactNode } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { ConnectionDuration } from "./connection-duration";
import type { ConnectionHistory } from "../lib/connection-duration";
// BEGIN owner-freeze: connection-control-style-import
import "./customer-connection-control.css";
// END owner-freeze: connection-control-style-import

type State = "on" | "off";
type Control = {
 desired_state:State;
 sync_state:"pending"|"failed"|"synced";
 version:number;
 last_error?:string|null;
};
type AgentStatus = {router_name:string;connection_mode:string;agent_version:string|null;last_seen_at:string|null;agent_error:string|null;agent_online:number;command_status:string|null;command_error:string|null};
type Read = {success:boolean; data:Control|null; router_mapped:boolean; pppoe_unique:boolean; agent?:AgentStatus|null; error?:string};

/** Observed connection state is independent of the requested secret state. */
export function connectionStatusBadge(status:string|null|undefined,t:(value:string)=>string){
 const label=status==="online"?"Online":status==="offline"?"Offline":"Unknown";
 return <small className="connection-actual-status connection-status-badge" data-connection-status={label.toLowerCase()} role="status" aria-label={`${t("Actual connection")}: ${t(label)}`} title={`${t("Actual connection")}: ${t(label)}`}><span aria-hidden="true">{status==="online"?"● ":"○ "}</span>{t(label)}</small>;
}

/** Internet control: never calls the customer Active/Inactive billing lifecycle API. */
export function CustomerConnectionControl({customerId,customerName,customerCode,lazy=false,allowed=true,observedStatus,connectionHistory,onlineSince,offlineSince,statusVisible=true,statusSourceColumns=[],compact=false,presentation="default",details}:{customerId:number;customerName?:string;customerCode?:string;lazy?:boolean;allowed?:boolean;observedStatus?:string|null;connectionHistory?:ConnectionHistory|null;onlineSince?:string|null;offlineSince?:string|null;statusVisible?:boolean;statusSourceColumns?:string[];compact?:boolean;presentation?:"default"|"list";details?:ReactNode}){
 const {t}=useUiLanguage();
 const minimal=presentation==="list";
 const [control,setControl]=useState<Control|null>(null);
 const [loaded,setLoaded]=useState(false);
 const [mapped,setMapped]=useState(false);
 const [unique,setUnique]=useState(false);
 const [agent,setAgent]=useState<AgentStatus|null>(null);
 const [busy,setBusy]=useState(false);
 const [optimistic,setOptimistic]=useState<State|null>(null);
 const [error,setError]=useState("");
 const [syncComplete,setSyncComplete]=useState(false);
 const requestedNotice=useRef<{desired:State;version:number}|null>(null);
 const root=useRef<HTMLDivElement>(null);
 const [visible,setVisible]=useState(!lazy);
 const readCurrent=useRef<(()=>Promise<Control|null>)|null>(null);
 const cancelRead=useRef<(()=>void)|null>(null);
 const mutation=useRef<{reader:(()=>Promise<Control|null>)|null}|null>(null);
 const target=useRef({customerId,allowed});
 target.current={customerId,allowed};
 async function read():Promise<Control|null>{
  if(!readCurrent.current)throw new Error("Connection status unavailable");
  return readCurrent.current();
 }
 useEffect(()=>{
  if(!lazy||typeof IntersectionObserver==="undefined"){setVisible(true);return;}
  let active=true;
  setVisible(false);
  const observer=new IntersectionObserver(entries=>{
   if(active)setVisible(entries.some(entry=>entry.isIntersecting));
  },{rootMargin:"100px"});
  if(root.current)observer.observe(root.current);
  return()=>{active=false;observer.disconnect();};
 },[customerId,lazy]);
 useEffect(()=>{
  let active=true;
  let pending:{controller:AbortController;promise:Promise<Control|null>}|null=null;
  const cancel=()=>{const current=pending;pending=null;current?.controller.abort();};
  const load=():Promise<Control|null>=>{
   if(!active||!allowed)return Promise.reject(new Error("Connection status unavailable"));
   if(pending)return pending.promise;
   const controller=new AbortController();
   const request={controller,promise:Promise.resolve<Control|null>(null)};
   request.promise=(async()=>{
    const response=await fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{
     credentials:"same-origin",cache:"no-store",signal:controller.signal
    });
    const result=await response.json() as Read;
    if(!active||controller.signal.aborted)throw new DOMException("Request cancelled","AbortError");
    if(!response.ok||!result.success)throw new Error(result.error||"Connection status unavailable");
    setControl(result.data);setMapped(result.router_mapped);setUnique(result.pppoe_unique);
    setAgent(result.agent||null);setLoaded(true);setError("");
    return result.data;
   })().finally(()=>{if(pending===request)pending=null;});
   pending=request;
   return request.promise;
  };
  readCurrent.current=load;cancelRead.current=cancel;
  setControl(null);setLoaded(false);setMapped(false);setUnique(false);setAgent(null);setError("");setBusy(false);setOptimistic(null);setSyncComplete(false);requestedNotice.current=null;
  return()=>{
   active=false;cancel();
   if(mutation.current?.reader===load)mutation.current=null;
   if(readCurrent.current===load)readCurrent.current=null;
   if(cancelRead.current===cancel)cancelRead.current=null;
  };
 },[customerId,allowed]);
 useEffect(()=>{
  if(!allowed)return;
  if(!visible)return;
  let active=true;
  const load=readCurrent.current,cancel=cancelRead.current;
  const refresh=()=>{
   if(document.visibilityState==="hidden"){cancel?.();return;}
   if(mutation.current)return;
   void load?.().catch(e=>{
    if(active&&e?.name!=="AbortError")setError(e instanceof Error?e.message:"Status unavailable");
   });
  };
  // Hydrate the persisted desired state before enabling a visible control.
  // Off-screen table rows do not compete with route navigation for requests.
  refresh();
  document.addEventListener("visibilitychange",refresh);
  return()=>{active=false;document.removeEventListener("visibilitychange",refresh);cancel?.();};
 },[customerId,lazy,allowed,visible]);
 // Poll only hydrated, visible controls; share one in-flight read per control.
 // Synced rows refresh less often so a disconnected ERP/router is not left green.
 // Reads never resubmit commands; reconnect processing stays in the server queue.
 useEffect(()=>{
  if(!allowed||!visible||busy||!loaded||!control)return;
  let active=true;
  const timer=window.setInterval(()=>{
   if(!active||mutation.current||document.visibilityState==="hidden")return;
   void read().catch(e=>{
    if(active&&e?.name!=="AbortError")setError(e instanceof Error?e.message:"Status unavailable");
   });
  },control.sync_state==="synced"?30000:2000);
  return()=>{active=false;window.clearInterval(timer);};
 },[allowed,visible,busy,loaded,control?.version,control?.sync_state,customerId]);
 // A save/queue acknowledgement is not a MikroTik acknowledgement. Only the
 // exact request this user submitted may announce completed router sync.
 useEffect(()=>{
  const submitted=requestedNotice.current;
  if(!submitted||!control)return;
  if(control.version>submitted.version){requestedNotice.current=null;return;}
  if(control.version===submitted.version&&control.desired_state===submitted.desired&&control.sync_state==="synced"){
   requestedNotice.current=null;setSyncComplete(true);
  }
 },[customerId,control?.version,control?.desired_state,control?.sync_state]);
 async function requestState(desired:State){
  if(!allowed||!loaded||!mapped||!unique||!Number.isSafeInteger(customerId)||customerId<=0||busy||mutation.current)return;
  if(target.current.customerId!==customerId||!target.current.allowed)return;
  const operation={reader:readCurrent.current};
  mutation.current=operation;
  const isCurrent=()=>mutation.current===operation&&readCurrent.current===operation.reader;
  setOptimistic(desired);setBusy(true);setError("");setSyncComplete(false);requestedNotice.current=null;
  try{
   const current=loaded?control:await read();
   if(!isCurrent())return;
   if(current?.desired_state===desired&&current.sync_state==="synced")return;
   // An earlier read must not overwrite the state returned by this command.
   cancelRead.current?.();
   const response=await fetch("/api/customer-connection-control",{
    method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({customer_id:customerId,desired_state:desired,expected_version:current?.version??0})
   });
   const result=await response.json() as {success?:boolean;error?:string;version?:number;sync_state?:Control["sync_state"]};
   if(!isCurrent())return;
   if(!response.ok||!result.success)throw new Error(result.error||"Could not save ON/OFF request");
   const nextControl:Control={desired_state:desired,sync_state:result.sync_state||"pending",version:result.version??current?.version??1};
   requestedNotice.current={desired,version:nextControl.version};
   setControl(nextControl);
  }catch(e){
   if(!isCurrent())return;
   const message=e instanceof Error?e.message:"Failed to save request";
   if(/Concurrent request; refresh and retry/i.test(message)){
    try{await read();}catch{if(isCurrent())setError("Could not refresh connection state");}
   }else setError(message);
  }
  finally{if(isCurrent()){mutation.current=null;setOptimistic(null);setBusy(false);}}
 }
 // A queued request is a desired state; it is not proof that the PPPoE session changed.
 const observed:State|null=observedStatus==="online"?"on":observedStatus==="offline"?"off":null;
 const desired:State|null=control?.desired_state??null;
 // Never infer a RouterOS secret configuration from online/offline session telemetry.
 const displayed:State|null=optimistic??desired;
 // When live status is Unknown/offline, the original switch still accepts an Internet ON request.
 const switchable=Boolean(allowed&&!busy&&loaded&&mapped&&unique&&Number.isSafeInteger(customerId)&&customerId>0);
 const connectionState=busy?"pending":!loaded||!control||!mapped||!unique?"unknown":error?"disconnected"
  :control.sync_state==="pending"?"pending":control.sync_state==="failed"?"failed"
  :agent&&agent.agent_online!==1?"disconnected":control.sync_state==="synced"?control.desired_state:"unknown";
 const confirmed=connectionState==="on"||connectionState==="off";
 const customerIdentity=[customerName?.trim(),customerCode?.trim()].filter((value,index,values)=>value&&values.indexOf(value)===index).join(" · ")||"#"+customerId;
 const stateDescription=control?.sync_state==="pending"
   ?`Requested ${desired?.toUpperCase()} · Pending Sync (not router-verified)`
   :control?.sync_state==="failed"
   ?`Requested ${desired?.toUpperCase()} · Sync failed`
   :control?.sync_state==="synced"
   ?`Requested ${desired?.toUpperCase()} · Synced`:"";
 const commandStatusMessage=control?.sync_state==="pending"&&agent
   ?agent.command_status==="pending"?t("Router command queued")
   :agent.command_status==="claimed"?t("Router claimed command; waiting for acknowledgement")
   :agent.command_status==="completed"?t("Router command completed, but this ON/OFF request is still pending")
   :!agent.command_status?t("No Router command found. Use Retry Sync."):""
   :"";
 const actualStatus=observed==="on"?"Online":observed==="off"?"Offline":"Unknown";
 const actualColor=actualStatus==="Online"?"var(--connection-positive, #166534)":actualStatus==="Offline"?"var(--connection-negative, #b4232c)":"var(--connection-neutral, #64748b)";
 const blockedMessage=loaded&&!mapped
   ?t("Router mapping missing or conflicting. Assign this client to its MikroTik router before ON/OFF.")
   :loaded&&mapped&&!unique
   ?t("PPPoE username missing or duplicated. ON/OFF is blocked.")
   :!allowed?t("You do not have permission to change Internet ON/OFF."):"";
 const detailsLabel=error?t("Status error")
   :blockedMessage?(!allowed?t("No permission"):!mapped?t("Mapping required"):t("PPPoE conflict"))
   :control?.sync_state==="failed"||agent?.command_status==="failed"?t("Sync failed")
   :control?.sync_state==="pending"?t("Pending Sync"):agent&&agent.agent_online!==1?t("Agent offline"):t("Details");
 const detailsColor=error||blockedMessage||control?.sync_state==="failed"||agent?.command_status==="failed"
   ?"var(--connection-negative, #b42318)":control?.sync_state==="pending"?"var(--jos-due, #865025)":"var(--jos-muted, #64748b)";
 const hasDiagnostics=Boolean(stateDescription||blockedMessage||agent||error||details);
 const failureMessage=error||(control?.sync_state==="failed"?(control.last_error||agent?.command_error||agent?.agent_error||t("Sync failed")):
  agent?.command_status==="failed"?(agent.command_error||agent.agent_error||t("Router command failed")):control?.sync_state!=="synced"?agent?.agent_error||"":"");
 const operationDescription=[blockedMessage,failureMessage,stateDescription,commandStatusMessage,agent&&agent.agent_online!==1?t("Agent offline"):""].filter(Boolean).join(" · ");
 const awaiting=busy||control?.sync_state==="pending";
 const needsRecovery=control?.sync_state==="pending"&&agent&&(!agent.command_status||agent.command_status==="completed");
 const diagnostics=<>
  {compact&&stateDescription&&<small aria-live="polite">{stateDescription}</small>}
  {blockedMessage&&<small role="status" style={{color:"var(--connection-negative, #b42318)"}}>{blockedMessage}</small>}
  {agent&&<small style={{color:agent.agent_online===1?"var(--connection-positive, #166534)":"var(--connection-negative, #b42318)"}}>
   {agent.router_name}: {agent.agent_online===1?t("Agent Online"):t("Agent offline")} · v{agent.agent_version||"unknown"}
  </small>}
  {commandStatusMessage&&<small role="status" style={{color:"var(--jos-due, #865025)"}}>{commandStatusMessage}</small>}
  {agent?.agent_error&&control?.sync_state!=="synced"&&agent.command_status!=="failed"&&<small role="alert" style={{color:"var(--connection-negative, #b42318)"}}>{agent.agent_error}</small>}
  {agent?.command_status==="failed"&&<small role="alert" style={{color:"var(--connection-negative, #b42318)"}}>{t("Router command failed")}: {agent.command_error||agent.agent_error||"Unknown RouterOS error"}</small>}
  {control&&control.sync_state!=="synced"&&mapped&&unique&&
   <button type="button" data-menu-key="internet-retry-sync" onClick={()=>void requestState(control.desired_state)} disabled={busy} style={{alignSelf:"start",justifySelf:"start",padding:"5px 8px",fontSize:11,border:"1px solid var(--jos-line, #94a3b8)",borderRadius:6,background:"var(--jos-paper, #fff)",color:"var(--jos-ink, #334155)"}}>{t("Retry Sync")}</button>}
  {error&&<small role="alert" style={{color:"var(--connection-negative, #b91c1c)"}}>{error}</small>}
  {details}
 </>;
 return <div ref={root} className={"connection-control"+(compact?" connection-control-compact":"")+(minimal?" connection-list-control":"")} aria-label="Internet connection ON/OFF" style={minimal?undefined:{display:"inline-flex",alignItems:"flex-start",flexDirection:"column",gap:compact?3:4,maxWidth:compact?144:235,lineHeight:1.25}}>
  <button type="button" role="switch" className={minimal?"connection-pill":undefined} data-menu-key="internet-onoff" data-connection-state={connectionState} data-desired-state={minimal?displayed||"unknown":undefined} aria-label={`${customerIdentity} · ${t("PPPoE desired state")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"}; ${t("Actual connection")}: ${t(actualStatus)}; ${t("click to request")} ${displayed==="on"?"OFF":"ON"}${minimal&&operationDescription?"; "+operationDescription:""}`}
   aria-checked={displayed===null?"mixed":displayed==="on"} aria-busy={minimal?awaiting:undefined} disabled={!switchable}
   title={`${t("PPPoE desired state")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"} · ${t("Actual connection")}: ${t(actualStatus)}${minimal&&operationDescription?" · "+operationDescription:""}`}
   onClick={()=>void requestState(displayed==="on"?"off":"on")}
   style={minimal?undefined:{display:"inline-flex",alignItems:"center",gap:2,minWidth:88,height:compact?30:32,border:"1px solid var(--jos-line, #cbd5e1)",borderRadius:18,padding:3,
    background:"var(--jos-paper, #fff)",color:"var(--jos-ink, #334155)",fontSize:12,fontWeight:800,cursor:switchable?"pointer":"not-allowed",opacity:switchable?1:.72}}>
   {minimal?<><span className="connection-pill-label">{displayed==="on"?"ON":displayed==="off"?"OFF":"…"}</span><span className="connection-pill-knob" aria-hidden="true">{awaiting&&<span className="connection-pill-progress"/>}</span></>:<>
    <span style={{flex:1,textAlign:"center",padding:"4px 8px",borderRadius:14,background:displayed==="on"?(confirmed?"#15803d":"#64748b"):"transparent",color:displayed==="on"?"white":"var(--jos-muted, #64748b)"}}>ON</span>
    <span style={{flex:1,textAlign:"center",padding:"4px 8px",borderRadius:14,background:displayed==="off"?(confirmed?"#dc2626":"#64748b"):"transparent",color:displayed==="off"?"white":"var(--jos-muted, #64748b)"}}>OFF</span>
   </>}
  </button>
  {syncComplete&&<div className="connection-sync-toast" role="status" aria-live="polite"><span>{t("MikroTik Sync Completed!")}</span><button type="button" data-menu-key="dismiss-sync-notice" aria-label={t("Close")} onClick={()=>setSyncComplete(false)}>×</button></div>}
  {!minimal&&displayed===null&&<small className="connection-config-unknown" role="status" style={{fontSize:10,color:"var(--jos-muted, #64748b)"}}>{t("PPPoE desired state")}: {t("Unknown")}</small>}
  {statusVisible&&(minimal?statusSourceColumns.reduceRight<ReactNode>((content,column)=><span key={column} data-list-col={column} style={{display:"contents"}}>{content}</span>,<ConnectionDuration status={observedStatus} since={observedStatus==="online"?onlineSince:observedStatus==="offline"?offlineSince:undefined} history={connectionHistory} neverLabel={t("Never connected")} presentation="status"/>):<small className="connection-actual-status" data-connection-status={actualStatus.toLowerCase()} role="status" aria-label={`${t("Actual connection")}: ${t(actualStatus)}`} title={`${t("Actual connection")}: ${t(actualStatus)}`} style={{fontSize:compact?10:11,fontWeight:700,color:actualColor}}>{compact?<><span aria-hidden="true">● </span>{t(actualStatus)}</>:<>{t("Actual connection")}: {t(actualStatus)}</>}</small>)}
  {!minimal&&busy&&<small aria-live="polite" style={{fontSize:11,color:"var(--jos-due, #865025)"}}>{t("Saving…")}</small>}
  {minimal?(failureMessage||needsRecovery)&&<div className="connection-operation-error" role={failureMessage?"alert":"status"}><span title={failureMessage||commandStatusMessage}>{failureMessage||commandStatusMessage}</span>
   {allowed&&control&&control.sync_state!=="synced"&&mapped&&unique&&<button type="button" data-menu-key="internet-retry-sync" onClick={()=>void requestState(control.desired_state)} disabled={busy}>{t("Retry Sync")}</button>}
  </div>:compact?hasDiagnostics&&<details className="connection-sync-details" style={{maxWidth:"100%",fontSize:11}}>
   <summary data-menu-key="internet-sync-details" style={{cursor:"pointer",color:detailsColor,fontSize:10,fontWeight:650}} title={stateDescription||blockedMessage||error||t("Internet connection ON/OFF")}><span aria-live="polite">{detailsLabel}</span></summary>
   <div style={{display:"grid",gap:6,marginTop:6,padding:8,border:"1px solid var(--jos-line, #cbd5e1)",borderRadius:7,background:"var(--jos-paper, #fff)",color:"var(--jos-ink, #334155)",overflowWrap:"anywhere"}}>{diagnostics}</div>
  </details>:<>
   {!busy&&stateDescription&&<small aria-live="polite" style={{fontSize:11,color:control?.sync_state==="failed"?"var(--connection-negative, #b42318)":control?.sync_state==="synced"?"var(--connection-positive, #166534)":"var(--jos-muted, #64748b)"}}>{stateDescription}</small>}
   {diagnostics}
  </>}
 </div>;
}

/** A bounded, explicit batch reuses each customer's scoped/versioned command API. */
export function CustomerConnectionBulkControl({ids,allowed,onUpdated}:{ids:number[];allowed:boolean;onUpdated?:()=>void}){
 const {t}=useUiLanguage();
 const active=useRef(true),running=useRef(false),cancelled=useRef(false);
 const [busy,setBusy]=useState(false),[results,setResults]=useState<Array<{id:number;state:string;message:string}>>([]);
 useEffect(()=>{active.current=true;return()=>{active.current=false;cancelled.current=true;};},[]);
 useEffect(()=>{if(!allowed)cancelled.current=true;},[allowed]);
 const selected=[...new Set(ids)].filter(id=>Number.isSafeInteger(id)&&id>0);
 async function disable(){
  if(!allowed||running.current||!selected.length||selected.length>100)return;
  if(!window.confirm(t("Request Internet OFF for {count} selected clients? Each router must acknowledge the change. Billing status will remain unchanged.").replace("{count}",String(selected.length))))return;
  running.current=true;cancelled.current=false;setBusy(true);setResults([]);
  const next:Array<{id:number;state:string;message:string}>=[];
  try{
   for(const id of selected){
    if(!active.current||cancelled.current)break;
    try{
     const response=await fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(id),{credentials:"same-origin",cache:"no-store"});
     const state=await response.json() as Read;
     if(!response.ok||!state.success)throw new Error(state.error||t("Connection status unavailable"));
     if(!state.router_mapped||!state.pppoe_unique)throw new Error(t("Router mapping or PPPoE identity needs attention"));
     if(!active.current||cancelled.current)break;
     if(state.data?.desired_state==="off")next.push({id,state:state.data.sync_state,message:t(state.data.sync_state==="synced"?"Already OFF · router verified":state.data.sync_state==="failed"?"OFF request failed · review Retry Sync":"OFF already pending · waiting for router")});
     else{
      const saved=await fetch("/api/customer-connection-control",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({customer_id:id,desired_state:"off",expected_version:state.data?.version??0})});
      const result=await saved.json() as {success?:boolean;sync_state?:string;data?:Control;error?:string};
      if(!saved.ok||!result.success)throw new Error(result.error||t("Request failed; review current state before retrying"));
      const status=result.data?.sync_state||result.sync_state||"pending";
      next.push({id,state:status,message:t(status==="synced"?"OFF · router verified":status==="failed"?"Sync failed":"OFF requested · waiting for router")});
     }
    }catch(error){next.push({id,state:"failed",message:error instanceof Error?error.message:t("Request outcome unknown; review before retrying")});}
    if(active.current)setResults([...next]);
   }
  }finally{running.current=false;if(active.current){setBusy(false);onUpdated?.();}}
 }
 if(!allowed)return null;
 return <><button type="button" className="bulk-disable" data-menu-key="billing-bulk-internet-off" disabled={busy||!selected.length||selected.length>100} onClick={()=>void disable()}>{busy?t("Requesting…"):t("Disable PPPoE")}</button>
  {busy&&<button type="button" onClick={()=>{cancelled.current=true;}}>{t("Stop remaining")}</button>}
  {results.length>0&&<details className="bulk-connection-result"><summary role="status">{t("Processed")}: {results.length} · {t("Pending")}: {results.filter(r=>r.state==="pending").length} · {t("Failed")}: {results.filter(r=>r.state==="failed").length}</summary><ul>{results.map(result=><li key={result.id}>#{result.id}: {result.message}</li>)}</ul></details>}
 </>;
}
