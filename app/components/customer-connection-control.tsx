import { useEffect, useRef, useState } from "react";

type State = "on" | "off";
type Control = {
 desired_state:State;
 sync_state:"pending"|"failed"|"synced";
 version:number;
 last_error?:string|null;
};
type Read = {success:boolean; data:Control|null; router_mapped:boolean; pppoe_unique:boolean; error?:string};

/** Internet control: never calls the customer Active/Inactive billing lifecycle API. */
export function CustomerConnectionControl({customerId,lazy=false,allowed=true,observedStatus}:{customerId:number;lazy?:boolean;allowed?:boolean;observedStatus?:string|null}){
 const [control,setControl]=useState<Control|null>(null);
 const rootRef=useRef<HTMLDivElement|null>(null);
 const [loaded,setLoaded]=useState(false);
 const [mapped,setMapped]=useState(false);
 const [unique,setUnique]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 async function read():Promise<Control|null>{
  const response=await fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store"});
  const result=await response.json() as Read;
  if(!response.ok||!result.success)throw new Error(result.error||"Connection status unavailable");
  setControl(result.data);
  setMapped(result.router_mapped);
  setUnique(result.pppoe_unique);
  setLoaded(true);
  return result.data;
 }
 useEffect(()=>{
  let valid=true;
  setControl(null);setLoaded(false);setMapped(false);setUnique(false);setError("");
  if(!allowed)return ()=>{valid=false;};
  // Lazy list rows must load the saved desired state when visible, not only on click.
  // Otherwise refresh incorrectly falls back to stale router telemetry and appears OFF.
  let started=false;
  const load=()=>{
   if(started||!valid)return;
   started=true;
   void fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store"})
    .then(async response=>{const result=await response.json() as Read;if(!response.ok||!result.success)throw new Error(result.error||"Connection status unavailable");return result;})
    .then(result=>{if(valid){setControl(result.data);setMapped(result.router_mapped);setUnique(result.pppoe_unique);setLoaded(true);}})
    .catch(e=>{if(valid)setError(e instanceof Error?e.message:"Status unavailable");});
  };
  if(!lazy){load();return ()=>{valid=false;};}
  const node=rootRef.current;
  if(!node||typeof IntersectionObserver==="undefined"){load();return ()=>{valid=false;};}
  const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){load();observer.disconnect();}},{rootMargin:"180px"});
  observer.observe(node);
  return ()=>{valid=false;observer.disconnect();};
 },[customerId,lazy,allowed]);
 // One lightweight 30-second refresh only for an active pending/failed control.
 // Lazy table rows do not poll until an operator actually uses their control.
 useEffect(()=>{
  if(!allowed||!loaded||!control||control.sync_state==="synced")return;
  let active=true;
  const timer=window.setInterval(()=>{
   void fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store"})
    .then(async res=>{const body=await res.json() as Read;if(!res.ok||!body.success)throw new Error(body.error||"Sync status unavailable");return body;})
    .then(body=>{if(active){setControl(body.data);setMapped(body.router_mapped);setUnique(body.pppoe_unique);}})
    .catch(()=>{/* Retain the last known desired state; never fabricate a router ACK. */});
  },30000);
  return()=>{active=false;window.clearInterval(timer);};
 },[allowed,loaded,control?.version,control?.sync_state,customerId]);
 async function requestState(desired:State){
  if(busy)return;
  setBusy(true);setError("");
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
  }catch(e){setError(e instanceof Error?e.message:"Failed to save request");}
  finally{setBusy(false);}
 }
 // Keep the original OFF — slider — ON appearance from the live-status column.
 // A queued request is a desired state; it is not proof that the PPPoE session changed.
 const observed:State|null=observedStatus==="online"?"on":observedStatus==="offline"?"off":null;
 const desired:State|null=control?.desired_state??null;
 const displayed:State|null=desired??observed;
 // When live status is Unknown/offline, the original switch still accepts an Internet ON request.
 const switchable=Boolean(allowed&&!busy);
 const stateDescription=control?.sync_state==="pending"
   ?`Requested ${desired?.toUpperCase()} · Pending Sync`
   :control?.sync_state==="failed"
   ?`Requested ${desired?.toUpperCase()} · Retry queued`
   :control?.sync_state==="synced"
   ?`Requested ${desired?.toUpperCase()} · Synced`:"";
 const choiceStyle=(side:State)=>({
  border:0,background:"transparent",padding:"2px 0",minWidth:24,
  fontSize:13,fontWeight:800 as const,
  color:displayed===side?(side==="on"?"#166534":"#991b1b"):"#94a3b8",
  cursor:allowed&&!busy?"pointer":"default",
 });
 return <div ref={rootRef} aria-label="Internet connection ON/OFF" style={{display:"inline-flex",flexDirection:"column",gap:4,maxWidth:235}}>
  <div role="group" aria-label="Internet ON/OFF control" style={{display:"inline-flex",alignItems:"center",gap:8,fontSize:13,fontWeight:800}}>
   {allowed?<button type="button" aria-label="Request Internet OFF" aria-pressed={desired==="off"} disabled={busy} onClick={()=>void requestState("off")} style={choiceStyle("off")}>OFF</button>
     :<span style={choiceStyle("off")}>OFF</span>}
   <button type="button" role="switch" aria-label="Toggle Internet connection request"
     aria-checked={displayed==="on"} disabled={!switchable}
     title={`Request Internet ${displayed==="on"?"OFF":"ON"}`}
     onClick={()=>void requestState(displayed==="on"?"off":"on")}
     style={{width:46,height:24,border:0,borderRadius:16,
      background:displayed==="on"?"#16a34a":displayed==="off"?"#dc2626":"#94a3b8",
      display:"inline-flex",alignItems:"center",padding:3,boxSizing:"border-box",
      justifyContent:displayed==="on"?"flex-end":"flex-start",
      cursor:switchable?"pointer":"default",opacity:1,flexShrink:0}}>
     <span aria-hidden="true" style={{width:18,height:18,borderRadius:"50%",background:"#fff",boxShadow:"0 1px 3px #0003"}}/>
   </button>
   {allowed?<button type="button" aria-label="Request Internet ON" aria-pressed={desired==="on"} disabled={busy} onClick={()=>void requestState("on")} style={choiceStyle("on")}>ON</button>
     :<span style={choiceStyle("on")}>ON</span>}
   {!observed&&<span aria-label="Router live connection status unknown" style={{color:"#64748b",fontSize:12}}>· Unknown</span>}
  </div>
  {busy&&<small aria-live="polite" style={{fontSize:11,color:"#92400e"}}>Saving…</small>}
  {!busy&&stateDescription&&<small aria-live="polite" style={{fontSize:11,color:control?.sync_state==="synced"?"#166534":"#92400e"}}>{stateDescription}{loaded&&!mapped?" · Router mapping needed":loaded&&!unique?" · PPPoE ID needed":""}</small>}
  {error&&<small role="alert" style={{color:"#b91c1c",fontSize:11}}>{error}</small>}
 </div>;
}
