import { useEffect, useState } from "react";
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
 async function read():Promise<Control|null>{
  const response=await fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store"});
  const result=await response.json() as Read;
  if(!response.ok||!result.success)throw new Error(result.error||"Connection status unavailable");
  setControl(result.data);
  setMapped(result.router_mapped);
  setUnique(result.pppoe_unique);
  setAgent(result.agent||null);
  setLoaded(true);
  return result.data;
 }
 useEffect(()=>{
  let valid=true;
  setControl(null);setLoaded(false);setMapped(false);setUnique(false);setAgent(null);setError("");
  // Always hydrate persisted desired state on mount, including lazy table rows.
  // A stale observed PPPoE status must never override a queued ON/OFF request.
  if(!allowed)return;
  void fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store"})
   .then(async response=>{const result=await response.json() as Read;if(!response.ok||!result.success)throw new Error(result.error||"Connection status unavailable");return result;})
   .then(result=>{if(valid){setControl(result.data);setMapped(result.router_mapped);setUnique(result.pppoe_unique);setAgent(result.agent||null);setLoaded(true);}})
   .catch(e=>{if(valid)setError(e instanceof Error?e.message:"Status unavailable");});
  return ()=>{valid=false;};
 },[customerId,lazy,allowed]);
 // Refresh pending/failed commands every 2 seconds without reloading the page.
 // Lazy table rows do not poll until an operator actually uses their control.
 useEffect(()=>{
  if(!allowed||!loaded||!control||control.sync_state==="synced")return;
  let active=true;
  const timer=window.setInterval(()=>{
   void fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store"})
    .then(async res=>{const body=await res.json() as Read;if(!res.ok||!body.success)throw new Error(body.error||"Sync status unavailable");return body;})
    .then(body=>{if(active){setControl(body.data);setMapped(body.router_mapped);setUnique(body.pppoe_unique);setAgent(body.agent||null);}})
    .catch(()=>{/* Retain the last known desired state; never fabricate a router ACK. */});
  },2000);
  return()=>{active=false;window.clearInterval(timer);};
 },[allowed,loaded,control?.version,control?.sync_state,customerId]);
 async function requestState(desired:State){
  if(busy)return;
  // Confirm a new Internet state request, but do not re-confirm an explicit retry
  // of an already persisted pending/failed request.
  if(control?.desired_state!==desired && !window.confirm(desired==="off"
   ? "Request PPPoE Internet OFF for this customer? This does not change billing status. The router may apply it later when online."
   : "Request PPPoE Internet ON for this customer? This does not change billing status. The router may apply it later when online."))return;
  setOptimistic(desired);setBusy(true);setError("");
  try{
   const current=loaded?control:await read();
   if(current?.desired_state===desired&&current.sync_state==="synced")return;
   const response=await fetch("/api/customer-connection-control",{
    method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({customer_id:customerId,desired_state:desired,expected_version:current?.version??0})
   });
   const result=await response.json() as {success?:boolean;error?:string;version?:number;sync_state?:Control["sync_state"]};
   if(!response.ok||!result.success)throw new Error(result.error||"Could not save ON/OFF request");
   setControl({desired_state:desired,sync_state:result.sync_state||"pending",version:result.version??current?.version??1});
  }catch(e){
   const message=e instanceof Error?e.message:"Failed to save request";
   if(/Concurrent request; refresh and retry/i.test(message)){
    try{await read();}catch{setError("Could not refresh connection state");}
   }else setError(message);
  }
  finally{setOptimistic(null);setBusy(false);}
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
 return <div aria-label="Internet connection ON/OFF" style={{display:"inline-flex",flexDirection:"column",gap:4,maxWidth:235}}>
  <button type="button" role="switch" aria-label={`${t("PPPoE desired state")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"}; ${t("Actual connection")}: ${t(actualStatus)}; ${t("click to request")} ${displayed==="on"?"OFF":"ON"}`}
   aria-checked={displayed===null?"mixed":displayed==="on"} disabled={!switchable}
   title={`${t("PPPoE desired state")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"} · ${t("Actual connection")}: ${t(actualStatus)}`}
   onClick={()=>void requestState(displayed==="on"?"off":"on")}
   style={{minWidth:68,height:30,border:0,borderRadius:18,padding:"4px 12px",
    background:"#334155",
    color:"#fff",fontSize:13,fontWeight:800,cursor:switchable?"pointer":"default"}}>
   {!loaded?"…":`${t("PPPoE")}: ${displayed==="on"?"ON":displayed==="off"?"OFF":"Unknown"}`}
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
