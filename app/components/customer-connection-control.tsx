import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

type State = "on" | "off";
type Control = {
 desired_state:State;
 sync_state:"pending"|"failed"|"synced";
 version:number;
 last_error?:string|null;
};
type AgentStatus = {router_name:string;connection_mode:string;agent_version:string|null;last_seen_at:string|null;agent_error:string|null;agent_online:number;command_status:string|null;command_error:string|null};
type Read = {success:boolean; data:Control|null; router_mapped:boolean; pppoe_unique:boolean; agent?:AgentStatus|null; error?:string};

/** Internet control: never calls the customer Active/Inactive billing lifecycle API. */
export function CustomerConnectionControl({customerId,lazy=false,allowed=true,observedStatus,compact=false}:{customerId:number;lazy?:boolean;allowed?:boolean;observedStatus?:string|null;compact?:boolean}){
 const {t}=useUiLanguage();
 const [control,setControl]=useState<Control|null>(null);
 const [loaded,setLoaded]=useState(false);
 const [mapped,setMapped]=useState(false);
 const [unique,setUnique]=useState(false);
 const [agent,setAgent]=useState<AgentStatus|null>(null);
 const [busy,setBusy]=useState(false);
 const [optimistic,setOptimistic]=useState<State|null>(null);
 const [error,setError]=useState("");
 const root=useRef<HTMLDivElement>(null);
 const [visible,setVisible]=useState(!lazy);
 const readCurrent=useRef<(()=>Promise<Control|null>)|null>(null);
 const cancelRead=useRef<(()=>void)|null>(null);
 const mutation=useRef<{reader:(()=>Promise<Control|null>)|null}|null>(null);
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
  setControl(null);setLoaded(false);setMapped(false);setUnique(false);setAgent(null);setError("");setBusy(false);setOptimistic(null);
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
 useEffect(()=>{
  if(!allowed||!visible||busy||!loaded||!control||control.sync_state==="synced")return;
  let active=true;
  const timer=window.setInterval(()=>{
   if(!active||mutation.current||document.visibilityState==="hidden")return;
   void read()
    .catch(()=>{/* Retain the last known desired state; never fabricate a router ACK. */});
  },2000);
  return()=>{active=false;window.clearInterval(timer);};
 },[allowed,visible,busy,loaded,control?.version,control?.sync_state,customerId]);
 async function requestState(desired:State){
  if(busy||mutation.current)return;
  // Confirm a new Internet state request, but do not re-confirm an explicit retry
  // of an already persisted pending/failed request.
  if(control?.desired_state!==desired && !window.confirm(desired==="off"
   ? "Request PPPoE Internet OFF for this customer? This does not change billing status. The router may apply it later when online."
   : "Request PPPoE Internet ON for this customer? This does not change billing status. The router may apply it later when online."))return;
  const operation={reader:readCurrent.current};
  mutation.current=operation;
  const isCurrent=()=>mutation.current===operation&&readCurrent.current===operation.reader;
  setOptimistic(desired);setBusy(true);setError("");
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
   setControl({desired_state:desired,sync_state:result.sync_state||"pending",version:result.version??current?.version??1});
  }catch(e){
   if(!isCurrent())return;
   const message=e instanceof Error?e.message:"Failed to save request";
   if(/Concurrent request; refresh and retry/i.test(message)){
    try{await read();}catch{if(isCurrent())setError("Could not refresh connection state");}
   }else setError(message);
  }
  finally{if(isCurrent()){mutation.current=null;setOptimistic(null);setBusy(false);}}
 }
 // Keep the original OFF — slider — ON appearance from the live-status column.
 // A queued request is a desired state; it is not proof that the PPPoE session changed.
 const observed:State|null=observedStatus==="online"?"on":observedStatus==="offline"?"off":null;
 const desired:State|null=control?.desired_state??null;
 // Never infer a RouterOS secret configuration from online/offline session telemetry.
 const displayed:State|null=optimistic??desired;
 // When live status is Unknown/offline, the original switch still accepts an Internet ON request.
 const switchable=Boolean(allowed&&!busy&&loaded&&mapped&&unique);
 const stateDescription=control?.sync_state==="pending"
   ?`Requested ${desired?.toUpperCase()} · Pending Sync (not router-verified)`
   :control?.sync_state==="failed"
   ?`Requested ${desired?.toUpperCase()} · Sync failed`
   :control?.sync_state==="synced"
   ?`Requested ${desired?.toUpperCase()} · Synced`:"";
 const compactSyncMessage=control?.sync_state==="pending"
   ?t("Pending · waiting for router")
   :control?.sync_state==="failed"
   ?t("Sync failed · check router error"):"";
 const commandStatusMessage=control?.sync_state==="pending"&&agent
   ?agent.command_status==="pending"?t("Router command queued")
   :agent.command_status==="claimed"?t("Router claimed command; waiting for acknowledgement")
   :agent.command_status==="completed"?t("Router command completed, but this ON/OFF request is still pending")
   :!agent.command_status?t("No Router command found. Use Retry Sync."):""
   :"";
 const actualStatus=observed==="on"?"Online":observed==="off"?"Offline":"Unknown";
 const actualColor=actualStatus==="Online"?"#166534":actualStatus==="Offline"?"#b4232c":"#64748b";
 return <div ref={root} aria-label="Internet connection ON/OFF" style={{display:"inline-flex",flexDirection:"column",gap:4,maxWidth:235}}>
  <button type="button" role="switch" aria-label={`${t("PPPoE desired state")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"}; ${t("Actual connection")}: ${t(actualStatus)}; ${t("click to request")} ${displayed==="on"?"OFF":"ON"}`}
   aria-checked={displayed===null?"mixed":displayed==="on"} disabled={!switchable}
   title={`${t("PPPoE desired state")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"} · ${t("Actual connection")}: ${t(actualStatus)}`}
   onClick={()=>void requestState(displayed==="on"?"off":"on")}
   style={{display:"inline-flex",alignItems:"center",gap:2,minWidth:88,height:32,border:"1px solid var(--jos-line, #cbd5e1)",borderRadius:18,padding:3,
    background:"var(--jos-paper, #fff)",color:"var(--jos-ink, #334155)",fontSize:12,fontWeight:800,cursor:switchable?"pointer":"not-allowed",opacity:switchable?1:.72}}>
   <span style={{flex:1,textAlign:"center",padding:"5px 8px",borderRadius:14,background:displayed==="on"?"#15803d":"transparent",color:displayed==="on"?"white":"var(--jos-muted, #64748b)"}}>ON</span>
   <span style={{flex:1,textAlign:"center",padding:"5px 8px",borderRadius:14,background:displayed==="off"?"#dc2626":"transparent",color:displayed==="off"?"white":"var(--jos-muted, #64748b)"}}>OFF</span>
  </button>
  <small role="status" aria-label={`${t("Actual connection")}: ${t(actualStatus)}`} style={{fontSize:compact?10:11,fontWeight:700,color:actualColor}}>{t("Actual connection")}: {t(actualStatus)}</small>
  {busy&&<small aria-live="polite" style={{fontSize:11,color:"#92400e"}}>Saving…</small>}
  {!busy&&(compact?compactSyncMessage:stateDescription)&&<small aria-live="polite" style={{fontSize:compact?10:11,color:control?.sync_state==="failed"?"#b42318":control?.sync_state==="synced"?"#166534":"#64748b"}}>{compact?compactSyncMessage:stateDescription}</small>}
  {loaded&&!mapped&&<small role="status" style={{fontSize:compact?10:11,color:"#b42318"}}>{t("Router mapping missing or conflicting. Assign this client to its MikroTik router before ON/OFF.")}</small>}
  {loaded&&mapped&&!unique&&<small role="status" style={{fontSize:compact?10:11,color:"#b42318"}}>{t("PPPoE username missing or duplicated. ON/OFF is blocked.")}</small>}
  {!allowed&&<small role="status" style={{fontSize:compact?10:11,color:"#b42318"}}>{t("You do not have permission to change Internet ON/OFF.")}</small>}
  {agent&&(!compact||control?.sync_state==="pending"||control?.sync_state==="failed")&&<small style={{fontSize:compact?10:11,color:agent.agent_online===1?"#166534":"#b42318"}}>
   {agent.router_name}: {agent.agent_online===1?t("Agent Online"):t("Agent offline")} · v{agent.agent_version||"unknown"}
  </small>}
  {commandStatusMessage&&<small role="status" style={{fontSize:compact?10:11,color:"#92400e"}}>{commandStatusMessage}</small>}
  {agent?.agent_error&&control?.sync_state!=="synced"&&agent.command_status!=="failed"&&<small role="alert" style={{fontSize:compact?10:11,color:"#b42318"}}>{agent.agent_error}</small>}
  {agent?.command_status==="failed"&&<small role="alert" style={{fontSize:compact?10:11,color:"#b42318"}}>{t("Router command failed")}: {agent.command_error||agent.agent_error||"Unknown RouterOS error"}</small>}
  {control&&control.sync_state!=="synced"&&mapped&&unique&&
   <button type="button" onClick={()=>void requestState(control.desired_state)} disabled={busy} style={{alignSelf:"start",padding:"3px 8px",fontSize:compact?10:11,border:"1px solid #94a3b8",borderRadius:5,background:"#fff",color:"#334155"}}>{t("Retry Sync")}</button>}
  {error&&<small role="alert" style={{color:"#b91c1c",fontSize:11}}>{error}</small>}
 </div>;
}
