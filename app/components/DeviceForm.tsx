import {useState} from "react";
import {NetworkLocationFields} from "./NetworkLocationFields";
import {MikrotikRouterForm,routerJson} from "./MikrotikRouterForm";
import {deviceModes,type Device,type Inventory,type Mode} from "../lib/device-workspace";

export function DeviceForm({data,device,close,saved}:{data:Inventory;device:Device|null;close:()=>void;saved:()=>void}){
  const choices=data.vendors.filter(v=>device?v.family===device.family:data.canAdd.includes(v.family));
  const [key,vendor]=useState(device?.vendorKey??choices[0]?.key??"");
  const v=choices.find(v=>v.key===key);
  const [modes,setModes]=useState<Mode[]>(device?.modes.filter(x=>x.enabled)??[]),[busy,pending]=useState(false),[error,fail]=useState("");
  const [requestId]=useState(()=>crypto.randomUUID());
  const change=(key:string,patch:Partial<Mode>)=>setModes(modes.map(m=>m.key===key?{...m,...patch}:m));
  function move(key:string,pos:number){const next=[...modes],old=next.findIndex(m=>m.key===key);next.splice(pos,0,next.splice(old,1)[0]);setModes(next)}
  return <><fieldset disabled={busy}><legend>Device vendor / type</legend><select aria-label="Device vendor" value={key} onChange={e=>{vendor(e.target.value);setModes([])}}>{choices.map(v=><option key={v.key} value={v.key}>{v.label}</option>)}</select></fieldset>
  {v?.family==="mikrotik"?<MikrotikRouterForm id={device?.id??null} branches={data.branches} pops={data.pops} close={close} saved={saved} visibleModes={v.modes}/>:
  v&&<form onSubmit={async e=>{e.preventDefault();if(busy)return;const form=new FormData(e.currentTarget);pending(true);fail("");
    try{await routerJson("/api/network/devices",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"save",id:device?.id,vendorKey:key,requestId,
      revision:device?.revision??0,name:form.get("name"),role:form.get("role"),branch_id:Number(form.get("branch_id"))||null,pop_id:Number(form.get("pop_id"))||null,
      direction:form.get("direction"),interval:Number(form.get("interval")),retries:Number(form.get("retries")),modes})});saved()}catch(err){fail(err instanceof Error?err.message:"Save failed.")}finally{pending(false)}
  }}><fieldset disabled={busy}><legend>Device &amp; location</legend><label>Device name<input name="name" required maxLength={128} defaultValue={device?.name}/></label>
    <label>Role<select name="role" defaultValue={device?.role}>{data.roles.map(r=><option key={r}>{r}</option>)}</select></label>
    <NetworkLocationFields branches={data.branches} pops={data.pops} initial={device??undefined} allowUnassigned/></fieldset>
    <fieldset disabled={busy}><legend>Connection modes &amp; priority failover</legend>
    {v.modes.map(k=>{const index=modes.findIndex(m=>m.key===k);return <div key={k} className="mk-w-policy"><label><input type="checkbox" checked={index>=0} onChange={e=>setModes(e.target.checked?[...modes,{key:k,enabled:true,host:"",port:"",username:"",secret:"",verify:true}]:modes.filter(m=>m.key!==k))}/>{deviceModes[k]}</label>
    {index>=0&&<label>Priority<select value={index} onChange={e=>move(k,Number(e.target.value))}>{modes.map((m,n)=><option value={n} key={m.key}>{n+1}</option>)}</select></label>}</div>})}</fieldset>
    {modes.filter(m=>m.key!=="heartbeat").map(m=><fieldset key={m.key} disabled={busy}><legend>{deviceModes[m.key]}</legend>
       <label>Host IP / domain<input value={m.host} required onChange={e=>change(m.key,{host:e.target.value})}/></label>
       <label>Port<input type="number" min={1} max={65535} required value={m.port} onChange={e=>change(m.key,{port:e.target.value})}/></label>
       {!["snmp2","tunnel"].includes(m.key)&&<label>Username<input autoComplete="off" value={m.username} onChange={e=>change(m.key,{username:e.target.value})}/></label>}
       <label>{m.key==="snmp2"?"Read-only community":m.key==="ssh_tunnel"?"SSH private key":m.key==="radius"?"Shared secret":"Credential"}<input type="password" autoComplete="new-password" aria-label={deviceModes[m.key]+" credential"} value={m.secret??""} placeholder={m.hasSecret?"Saved credential":undefined} required={!m.hasSecret&&m.key!=="tunnel"} onChange={e=>change(m.key,{secret:e.target.value})}/></label>
       {m.key==="snmp3"&&<label>Security profile<input value={m.profile??""} onChange={e=>change(m.key,{profile:e.target.value})}/></label>}
       {["olt_web","restconf"].includes(m.key)&&<label><input type="checkbox" checked={m.verify} required onChange={e=>change(m.key,{verify:e.target.checked})}/>Verify TLS certificate</label>}</fieldset>)}
    <fieldset disabled={busy}><legend>Bi-directional sync</legend><label>Sync direction<select name="direction" defaultValue={device?.direction??"both"}><option value="both">Both directions</option><option value="pull">Device → ERP</option><option value="push">ERP → Device</option><option value="off">Paused</option></select></label>
    <label>Polling interval (seconds)<input name="interval" type="number" min="1" required defaultValue={device?.interval??""}/></label>
    <label>Retry limit<input name="retries" type="number" min="0" required defaultValue={device?.retries??""}/></label></fieldset>
    {error&&<p role="alert">{error}</p>}<footer><button type="button" disabled={busy} onClick={close}>Cancel</button><button disabled={busy||!modes.length}>Save Device</button></footer></form>}</>;
}
