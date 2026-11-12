export type HrmDeviceHealthInput={
 vendor?:string|null;status?:string|null;ingest_enabled?:number|null;
 last_heartbeat_at?:string|null;last_probe_at?:string|null;last_probe_online?:number|null;
};
export const HRM_HEARTBEAT_INTERVAL_SECONDS=60;
export const HRM_OFFLINE_AFTER_SECONDS=180;
/** D1 sqlite datetime('now') is UTC with no offset; parse it as such, never in user's browser timezone. */
export function hrmTimeMillis(value:string|null|undefined):number|null{
 if(!value||typeof value!=="string")return null;
 const normalized=/^\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d$/.test(value)?value.replace(" ","T")+"Z":value;
 const t=Date.parse(normalized);
 return Number.isFinite(t)?t:null;
}
export function hrmDeviceHealth(d:HrmDeviceHealthInput,now=Date.now()){
 if(d.vendor==="Mobile GPS")return {connection_status:"not_applicable",status_label:"Mobile GPS",reason:"Mobile attendance is verified per staff punch, not by a terminal heartbeat.",heartbeat_age_seconds:null};
 if(d.status==="disabled"||Number(d.ingest_enabled||0)!==1)return {connection_status:"disabled",status_label:"Disabled",reason:"Device connector ingestion is not enabled.",heartbeat_age_seconds:null};
 const heartbeat=hrmTimeMillis(d.last_heartbeat_at),probe=hrmTimeMillis(d.last_probe_at);
 if(heartbeat===null||probe===null||d.last_probe_online===null||d.last_probe_online===undefined)return {connection_status:"pending",status_label:"Pending",reason:"No authenticated device reachability probe received; past attendance is not proof of current connectivity.",heartbeat_age_seconds:null};
 const age=Math.floor((now-heartbeat)/1000),probeAge=Math.floor((now-probe)/1000);
 if(age< -30||probeAge< -30)return {connection_status:"pending",status_label:"Pending",reason:"Probe timestamp is in the future.",heartbeat_age_seconds:null};
 if(age>HRM_OFFLINE_AFTER_SECONDS||probeAge>HRM_OFFLINE_AFTER_SECONDS)return {connection_status:"offline",status_label:"Offline",reason:"No fresh verified device reachability probe within three minutes.",heartbeat_age_seconds:Math.max(0,age)};
 if(Number(d.last_probe_online)!==1)return {connection_status:"offline",status_label:"Offline",reason:"Authenticated connector reports the physical terminal was unreachable.",heartbeat_age_seconds:Math.max(0,age)};
 return {connection_status:"online",status_label:"Online",reason:"Authenticated connector successfully reached the physical terminal recently.",heartbeat_age_seconds:Math.max(0,age)};
}
