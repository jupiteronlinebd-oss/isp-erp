import {useState} from "react";
import {UnifiedSearchBar} from "./UnifiedSearchBar";
type Device={id:number;name:string;type:string;device_type:string;vendor:string;brand:string;status:string;management_host:string|null;model:string|null};
type Onu={id:number;olt_name:string;pon_port_key:string;onu_key:string;status:string;rx_power_dbm:number|null;last_seen_at:string|null};
type Props={devices:Device[];onus:Onu[];enroll:boolean;onEnroll:(body:Record<string,unknown>)=>Promise<boolean>};
export function MonitoringInventory({devices,onus,enroll,onEnroll}:Props){
  const [filter,setFilter]=useState("All"),[query,setQuery]=useState(""),[saving,setSaving]=useState(false);
  const rows=devices.map(d=>{
    const type=(d.device_type||d.type||"").toLowerCase(),vendor=(d.vendor||d.brand||"").toLowerCase();
    return {key:"device-"+d.id,category:type==="olt"?"OLT":type==="mikrotik"||vendor==="mikrotik"?"MikroTik":type==="switch"&&vendor.includes("huawei")?"Huawei switch":"Device",name:d.name,status:d.status,source:[d.vendor||d.brand,d.model].filter(Boolean).join(" · "),sample:d.management_host};
  }).concat(onus.map(o=>({key:"onu-"+o.id,category:"Client ONU",name:o.olt_name+" / "+o.pon_port_key+" / "+o.onu_key,status:o.status,source:o.rx_power_dbm==null?"":o.rx_power_dbm+" dBm",sample:o.last_seen_at})));
  const matching=rows.filter(r=>(filter==="All"||r.category===filter)&&[r.name,r.status,r.source,r.category,r.sample].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="monitor-inventory" id="monitor-inventory">
    <h2>Monitoring inventory</h2><div className="monitor-filters">{["All","OLT","MikroTik","Huawei switch","Client ONU"].map(item=><button key={item} type="button" aria-pressed={item===filter} onClick={()=>setFilter(item)}>{item}</button>)}
    <UnifiedSearchBar placeholder="Search monitored devices and ONUs" value={query} onQuery={setQuery}/></div>
    <div className="monitor-scroll"><table><thead><tr><th>Device / ONU</th><th>Type</th><th>Reported status</th><th>Source</th><th>Host / last sample</th></tr></thead><tbody>{matching.map(r=><tr key={r.key}><th scope="row">{r.name}</th><td>{r.category}</td><td>{r.status||"Unknown"}</td><td>{r.source||"—"}</td><td>{r.sample||"—"}</td></tr>)}</tbody></table></div>
    {!matching.length&&<p>No matching observations or devices.</p>}
    {enroll&&<details><summary>Add monitored device</summary><form onSubmit={async e=>{
      e.preventDefault();if(saving)return;const form=e.currentTarget;setSaving(true);
      try{if(await onEnroll({operation:"register_monitor_device",...Object.fromEntries(new FormData(form))}))form.reset()}finally{setSaving(false)}
    }}>
      <label>Name<input name="name" required maxLength={120}/></label><label>Type<select name="kind"><option value="mikrotik">MikroTik router</option><option value="olt">OLT</option><option value="switch">Switch</option></select></label>
      <label>Vendor<input name="vendor" required maxLength={80}/></label><label>Management host<input name="host" required maxLength={253}/></label>
      <label>Management port<input name="port" type="number" required min="1" max="65535"/></label>
      <label>Branch ID (optional)<input name="branch" type="number" min="1"/></label><label>POP ID (optional)<input name="pop" type="number" min="1"/></label><button disabled={saving}>Add device</button>
    </form></details>}
  </section>;
}
