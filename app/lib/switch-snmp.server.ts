import type {OracleSnmpWriteGuard} from "./nms-snmp-secret.server";
/**
 * Standard IETF IF-MIB / IF-X-MIB read-only OIDs for Ethernet switch ports.
 * Only GET / GETNEXT / GETBULK / subtree operations; no SNMP SET or writes.
 */
export const SWITCH_STANDARD_OIDS = Object.freeze({
  ifIndex:"1.3.6.1.2.1.2.2.1.1",
  ifDescr:"1.3.6.1.2.1.2.2.1.2",
  ifType:"1.3.6.1.2.1.2.2.1.3",
  ifSpeed:"1.3.6.1.2.1.2.2.1.5",
  ifOperStatus:"1.3.6.1.2.1.2.2.1.8",
  ifName:"1.3.6.1.2.1.31.1.1.1.1",
  ifHCInOctets:"1.3.6.1.2.1.31.1.1.1.6",
  ifHCOutOctets:"1.3.6.1.2.1.31.1.1.1.10",
  ifHighSpeed:"1.3.6.1.2.1.31.1.1.1.15",
  ifAlias:"1.3.6.1.2.1.31.1.1.1.18",
});
type PortInput = {
  if_index:unknown; if_name?:unknown; if_alias?:unknown; if_descr?:unknown;
  if_type?:unknown; status:unknown; speed_bps?:unknown;
  rx_bytes?:unknown;tx_bytes?:unknown;rx_bps?:unknown;tx_bps?:unknown;
};
const clean=(v:unknown,max:number)=>typeof v==="string"?v.trim().slice(0,max):"";
const nint=(v:unknown,max:number):number|null=>v==null?null:typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
function classify(name:string,descr:string,speed:number|null){
  const desc=(name+" "+descr).toLowerCase();
  if(/sfp\+|qsfp/.test(desc))return "SFP+";
  if(/sfp/.test(desc))return "SFP";
  if(/10ge|10g|10gbe/.test(desc)||speed!==null&&speed>=10_000_000_000)return "10GE";
  return "GE";
}
// Only explicit input/device validation errors are permanent for delivery.
export class SwitchSnmpValidationError extends Error {}
export class SwitchSnmpReplayConflict extends Error {}
export type SwitchSnmpPayload={
 device_id:unknown;snmp_version:unknown;source_timestamp:unknown;ports:unknown;
};
/** Latest port snapshot + bounded CCTV-style FIFO traffic ring; never updates device or OLT rows. */
export async function ingestSwitchSnmpPayload(db:D1Database,payload:SwitchSnmpPayload,writeGuard?:OracleSnmpWriteGuard){
  if(payload.snmp_version!=="v2c"&&payload.snmp_version!=="v3")throw new SwitchSnmpValidationError("Only read-only SNMP v2c/v3 collector payloads are accepted");
  if(!Number.isSafeInteger(payload.device_id)||Number(payload.device_id)<1)throw new SwitchSnmpValidationError("Invalid switch ID");
  const deviceId=Number(payload.device_id);
  const device=await db.prepare(
    "SELECT id FROM network_devices WHERE id=? AND lower(coalesce(device_type,type))='switch' AND lower(coalesce(status,''))!='archived'"
  ).bind(deviceId).first();
  if(!device)throw new SwitchSnmpValidationError("Registered active Switch not found");
  if(typeof payload.source_timestamp!=="string"||payload.source_timestamp.length>48)throw new SwitchSnmpValidationError("Invalid sample timestamp");
  const tsMs=Date.parse(payload.source_timestamp);
  if(!Number.isFinite(tsMs)||tsMs<Date.now()-10*60000||tsMs>Date.now()+60000)throw new SwitchSnmpValidationError("Stale or future sample");
  const timestamp=new Date(tsMs).toISOString();
  if(!Array.isArray(payload.ports)||payload.ports.length===0||payload.ports.length>512)throw new SwitchSnmpValidationError("Supply 1–512 physical port samples");
  const seen=new Set<number>();
  const rows:Record<string,string|number|null>[]=[];
  for(const raw of payload.ports as PortInput[]){
    if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new SwitchSnmpValidationError("Invalid port object");
    const idx=nint(raw.if_index,1_000_000);
    if(idx===null||idx<1||seen.has(idx))throw new SwitchSnmpValidationError("Duplicate or invalid ifIndex");
    seen.add(idx);
    const name=clean(raw.if_name,90)||clean(raw.if_descr,90)||"if"+idx;
    const alias=clean(raw.if_alias,200);
    const descr=clean(raw.if_descr,120);
    const status=raw.status;
    if(typeof status!=="string"||!["up","down","unknown"].includes(status))throw new SwitchSnmpValidationError("Invalid port status");
    const speed=nint(raw.speed_bps,1_000_000_000_000);
    const rx=nint(raw.rx_bytes,Number.MAX_SAFE_INTEGER);
    const tx=nint(raw.tx_bytes,Number.MAX_SAFE_INTEGER);
    const rxBps=nint(raw.rx_bps,1_000_000_000_000);
    const txBps=nint(raw.tx_bps,1_000_000_000_000);
    if([raw.speed_bps,raw.rx_bytes,raw.tx_bytes,raw.rx_bps,raw.tx_bps].some((v,i)=>v!=null&&[speed,rx,tx,rxBps,txBps][i]===null))
      throw new SwitchSnmpValidationError("Invalid port counter or speed");
    const kind=classify(name,descr,speed);
    rows.push({if_index:idx,if_name:name,if_alias:alias||null,port_type:kind,status,speed_bps:speed,rx_bytes:rx,tx_bytes:tx,rx_bps:rxBps,tx_bps:txBps});
  }
  // Latest metadata and retained historical counters can attest a replay.
  // A conflicting mixed batch must not modify any existing or new rows.
  const fields=["if_name","if_alias","port_type","status","speed_bps","rx_bytes","tx_bytes","rx_bps","tx_bps"];
  const counters=fields.slice(-4);
  const extract=(field:string)=>"json_extract(r.value,'$."+field+"')";
  const predicate=(table:string,columns:string[])=>
    "EXISTS (SELECT 1 FROM json_each(?) r JOIN "+table+
    " s ON s.device_id=? AND s.source_timestamp=? AND s.if_index="+extract("if_index")+
    " WHERE "+columns.map(c=>"s."+c+" IS NOT "+extract(c)).join(" OR ")+")";
  const conflict="("+predicate("switch_snmp_ports_latest",fields)+" OR "+
    predicate("switch_snmp_traffic_samples",counters)+")";
  const incoming=JSON.stringify(rows);
  const guardArgs=[incoming,deviceId,timestamp,incoming,deviceId,timestamp];
  const authorizationSQL=writeGuard?" AND "+writeGuard.sql:"",authorizationArgs=writeGuard?.args??[];
  const result=await db.batch([
    db.prepare("SELECT "+conflict+" AS conflict"+(writeGuard?", "+writeGuard.sql+" AS authorized":"")).bind(...guardArgs,...authorizationArgs),
    db.prepare(
      "INSERT INTO switch_snmp_ports_latest(device_id,if_index,"+fields.join(",")+",source_timestamp) "+
      "SELECT ?,"+extract("if_index")+","+fields.map(extract).join(",")+",? FROM json_each(?) r WHERE NOT "+conflict+authorizationSQL+
      " ON CONFLICT(device_id,if_index) DO UPDATE SET "+
      [...fields,"source_timestamp"].map(c=>c+"=excluded."+c).join(",")+
      ",updated_at=datetime('now') WHERE excluded.source_timestamp>switch_snmp_ports_latest.source_timestamp"
    ).bind(deviceId,timestamp,incoming,...guardArgs,...authorizationArgs),
    db.prepare(
      "INSERT OR IGNORE INTO switch_snmp_traffic_samples(device_id,if_index,source_timestamp,"+counters.join(",")+") "+
      "SELECT ?,"+extract("if_index")+",?,"+counters.map(extract).join(",")+
      " FROM json_each(?) r WHERE NOT "+conflict+authorizationSQL
    ).bind(deviceId,timestamp,incoming,...guardArgs,...authorizationArgs)
  ]);
  const replayConflict=result[0]?.results?.[0] as {conflict?:number;authorized?:number}|undefined;
  if(writeGuard){
    if(replayConflict?.authorized===0)throw new SwitchSnmpReplayConflict("Oracle collection permission changed");
    if(replayConflict?.authorized!==1)throw Error("Missing Switch authorization check");
  }
  if(replayConflict?.conflict===1)throw new SwitchSnmpReplayConflict("Conflicting Switch observation at existing timestamp");
  if(replayConflict?.conflict!==0)throw new Error("Missing Switch replay check");
  // The existing FIFO trigger retains the newest 160k traffic samples.
  return {device_id:deviceId,accepted:seen.size,source_timestamp:timestamp,retention_mode:"fifo"};
}
