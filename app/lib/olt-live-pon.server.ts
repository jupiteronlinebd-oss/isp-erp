/** Read-only PON drilldown over the existing authenticated NMS observations.
 * Never create a PON/ONU record, infer LOS from optical power, or call a device.
 * The installation DB and existing staff session establish the tenant boundary.
 */
type Statement={bind(...values:unknown[]):Statement;all<T>():Promise<{results:T[]}>};
type Database={prepare(sql:string):Statement};
type Scope={staffId:number;allBranches:boolean;customerDetails:boolean};
export type LivePon={pon_port_key:string;known:number;fresh:number;online:number;offline:number;los:number;avg_rx_dbm:number|null};
export type LiveOnu={id:number;onu_key:string;serial_number:string|null;learned_mac:string|null;status:string;fresh:number;rx_power_dbm:number|null;tx_power_dbm:number|null;last_seen_at:string|null;customer_id:number|null;customer_name:string|null;pppoe_username:string|null};
const fresh="julianday(o.last_seen_at) BETWEEN julianday('now','-5 minutes') AND julianday('now')";
const deviceScope="d.id=? AND lower(COALESCE(d.device_type,d.type,''))='olt' AND lower(COALESCE(d.status,''))<>'archived' AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id)))";
const bounded=(v:unknown,n:number)=>typeof v==="string"&&v.length<=n&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():"";
export async function readLivePon(db:Database,scope:Scope,deviceId:number|null,ponInput:unknown,queryInput:unknown,verifiedCustomerSql:string){
 const query=bounded(queryInput,80).toLowerCase(),requestedPon=bounded(ponInput,80);
 const empty={deviceId,pons:[] as LivePon[],selectedPon:null as string|null,rows:[] as LiveOnu[],hasMore:false,query,available:true};
 if(!deviceId||!Number.isSafeInteger(deviceId)||deviceId<=0||!Number.isSafeInteger(scope.staffId)||scope.staffId<=0)return empty;
 const args=[deviceId,scope.allBranches?1:0,scope.staffId];
 const groups=await db.prepare(`SELECT o.pon_port_key,COUNT(*) known,
  SUM(CASE WHEN ${fresh} THEN 1 ELSE 0 END) fresh,
  SUM(CASE WHEN (${fresh}) AND o.status='online' THEN 1 ELSE 0 END) online,
  SUM(CASE WHEN (${fresh}) AND o.status='offline' THEN 1 ELSE 0 END) offline,
  SUM(CASE WHEN (${fresh}) AND o.status='los' THEN 1 ELSE 0 END) los,
  AVG(CASE WHEN (${fresh}) AND o.status='online' THEN o.rx_power_dbm END) avg_rx_dbm
  FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id
  WHERE ${deviceScope} GROUP BY o.pon_port_key ORDER BY o.pon_port_key LIMIT 512`).bind(...args).all<LivePon>();
 const pons=groups.results||[],selectedPon=pons.some(p=>p.pon_port_key===requestedPon)?requestedPon:null;
 if(!selectedPon)return {...empty,pons};
 // This SQL fragment is the existing server-owned VERIFIED_CUSTOMER_ONU_SQL,
 // never request input. No customer fields are joined without customer permission.
 const verified=scope.customerDetails?`SELECT o.id AS onu_id,c.id AS customer_id,c.name AS customer_name,c.username AS pppoe_username
   FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id
   JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id JOIN customers c ON c.id=m.customer_id
   LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
   WHERE o.olt_device_id=? AND o.pon_port_key=? AND ${verifiedCustomerSql}`:
   "SELECT NULL AS onu_id,NULL AS customer_id,NULL AS customer_name,NULL AS pppoe_username WHERE 0";
 const mappingArgs=scope.customerDetails?[deviceId,selectedPon,scope.allBranches?1:0,scope.staffId]:[];
 const data=await db.prepare(`WITH verified AS (${verified})
   SELECT o.id,o.onu_key,o.serial_number,o.learned_mac,
   CASE WHEN ${fresh} THEN o.status ELSE 'unknown' END status,CASE WHEN ${fresh} THEN 1 ELSE 0 END fresh,
   CASE WHEN ${fresh} THEN o.rx_power_dbm END rx_power_dbm,
   CASE WHEN ${fresh} THEN o.tx_power_dbm END tx_power_dbm,o.last_seen_at,
   v.customer_id,v.customer_name,v.pppoe_username
   FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id LEFT JOIN verified v ON v.onu_id=o.id
   WHERE ${deviceScope} AND o.pon_port_key=?
   AND (?='' OR instr(lower(COALESCE(o.onu_key,'')),?)>0 OR instr(lower(COALESCE(o.serial_number,'')),?)>0
   OR instr(lower(COALESCE(o.learned_mac,'')),?)>0 OR instr(lower(COALESCE(v.pppoe_username,'')),?)>0
   OR instr(lower(COALESCE(v.customer_name,'')),?)>0)
   ORDER BY o.onu_key,o.id LIMIT 101`).bind(...mappingArgs,...args,selectedPon,query,query,query,query,query,query).all<LiveOnu>();
 const rows=data.results||[];
 return {...empty,pons,selectedPon,rows:rows.slice(0,100),hasMore:rows.length>100};
}

/** Age of an actual observation; future or malformed device clocks are unknown. */
export const observationAgeMinutes=(v:string|null|undefined,now=Date.now())=>{
 if(!v)return Infinity;
 const normalized=String(v).trim().replace(" ","T");
 const ms=Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(normalized)?normalized:normalized+"Z");
 return Number.isFinite(ms)&&ms<=now?(now-ms)/60000:Infinity;
};
type ConnectorOnu={device_id:number;item_key:string;status:string|null;source_timestamp:string};
/** Caller supplies the already authorized device IDs. Use observation time,
 * not insert order, because a durable collector can deliver out of order. */
export async function readFreshConnectorOnus(db:Database,ids:number[]):Promise<ConnectorOnu[]>{
 if(!ids.length)return [];
 const result=await db.prepare(`WITH ranked AS (
  SELECT device_id,item_key,status,source_timestamp,
  ROW_NUMBER() OVER(PARTITION BY device_id,item_key ORDER BY julianday(source_timestamp) DESC,id DESC) AS rn
  FROM olt_connector_samples WHERE sample_type='onu' AND device_id IN (${ids.map(()=>"?").join(",")})
  AND julianday(source_timestamp) BETWEEN julianday('now','-5 minutes') AND julianday('now')
 ) SELECT device_id,item_key,status,source_timestamp FROM ranked WHERE rn=1 ORDER BY device_id,item_key LIMIT 20000`).bind(...ids).all<ConnectorOnu>();
 return result.results||[];
}
