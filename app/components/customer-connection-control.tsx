import { useEffect, useState } from "react";

type State = "on" | "off";
type Control = {
 desired_state:State;
 sync_state:"pending"|"failed"|"synced";
 version:number;
 last_error?:string|null;
};
type Read = {success:boolean; data:Control|null; router_mapped:boolean; pppoe_unique:boolean; error?:string};

/** Internet control: never calls the customer Active/Inactive billing lifecycle API. */
export function CustomerConnectionControl({customerId,lazy=false,allowed=true}:{customerId:number;lazy?:boolean;allowed?:boolean}){
 const [control,setControl]=useState<Control|null>(null);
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
  if(lazy)return;
  void fetch("/api/customer-connection-control?customer_id="+encodeURIComponent(customerId),{credentials:"same-origin",cache:"no-store"})
   .then(async response=>{const result=await response.json() as Read;if(!response.ok||!result.success)throw new Error(result.error||"Connection status unavailable");return result;})
   .then(result=>{if(valid){setControl(result.data);setMapped(result.router_mapped);setUnique(result.pppoe_unique);setLoaded(true);}})
   .catch(e=>{if(valid)setError(e instanceof Error?e.message:"Status unavailable");});
  return ()=>{valid=false;};
 },[customerId,lazy]);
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
 const status=busy?"Saving…":!loaded?"Not checked":!control?"No instruction":control.sync_state==="synced"?"Synced":control.sync_state==="failed"?"Retry queued":"Pending Sync";
 if(!allowed)return null;
 return <div aria-label="Internet connection ON/OFF" style={{display:"inline-flex",flexDirection:"column",gap:4,maxWidth:220}}>
  <div style={{display:"inline-flex",alignItems:"center",gap:5}}>
   <button type="button" aria-label="Request Internet ON" aria-pressed={control?.desired_state==="on"} disabled={busy}
    onClick={()=>void requestState("on")} style={{border:"1px solid #16a34a",background:control?.desired_state==="on"?"#dcfce7":"white",color:"#166534",borderRadius:8,padding:"7px 9px",fontSize:12,fontWeight:800,minHeight:35}}>ON</button>
   <button type="button" aria-label="Request Internet OFF" aria-pressed={control?.desired_state==="off"} disabled={busy}
    onClick={()=>void requestState("off")} style={{border:"1px solid #dc2626",background:control?.desired_state==="off"?"#fee2e2":"white",color:"#991b1b",borderRadius:8,padding:"7px 9px",fontSize:12,fontWeight:800,minHeight:35}}>OFF</button>
  </div>
  <small aria-live="polite" style={{fontSize:11,color:control?.sync_state==="synced"?"#166534":"#92400e"}}>{status}{loaded&&!mapped?" · Router mapping needed":loaded&&!unique?" · PPPoE ID needed":""}</small>
  {error&&<small role="alert" style={{color:"#b91c1c",fontSize:11}}>{error}</small>}
 </div>;
}
