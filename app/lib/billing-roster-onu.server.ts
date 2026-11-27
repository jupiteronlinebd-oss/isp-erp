import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "./verified-customer-onu.server";

type StoredOpticalRow = {
  customer_id:number; olt_name:string; pon_port_key:string; onu_key:string;
  last_seen_at:string|null; router_vlan_id?:number|null; status:string|null; fresh:number; rx_power_dbm:number|null; tx_power_dbm:number|null;
};
export type BillingRosterOnu = Pick<StoredOpticalRow,"olt_name"|"pon_port_key"|"onu_key"|"last_seen_at"|"rx_power_dbm"|"tx_power_dbm"|"router_vlan_id"> & {
  state:"online"|"offline"|"los"|"unknown"|"stale";
};

/** Read stored observations for the already-scoped page only; no collector commands. */
export async function loadBillingRosterOnus(db:D1Database,visibleIds:number[],scope:{staffId:number;allBranches:boolean}){
  const ids=[...new Set(visibleIds.filter(id=>Number.isSafeInteger(id)&&id>0))];
  const views=new Map<number,BillingRosterOnu>();
  const fresh="julianday(o.last_seen_at) BETWEEN julianday('now','-5 minutes') AND julianday('now')";
  const online="lower(trim(o.status))='online'";
  const scoped=scope.allBranches?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs=scope.allBranches?[]:[scope.staffId];
  let vlan="NULL";
  try{
    const schema=await db.prepare("PRAGMA table_info(nms_onu_pppoe_mappings)").all<{name:string}>();
    if(schema.results?.some(column=>column.name==="router_vlan_id"))vlan="m.router_vlan_id";
  }catch{/* Older fixtures and schemas still expose authorized OLT/Port/Power. */}
  try{
    for(let offset=0;offset<ids.length;offset+=90){
      const chunk=ids.slice(offset,offset+90);
      const read=await db.prepare(`SELECT c.id customer_id,d.name olt_name,o.pon_port_key,o.onu_key,o.last_seen_at,o.status,${vlan} router_vlan_id,
        CASE WHEN ${fresh} THEN 1 ELSE 0 END fresh,
        CASE WHEN ${fresh} AND ${online} THEN o.rx_power_dbm END rx_power_dbm,
        CASE WHEN ${fresh} AND ${online} THEN o.tx_power_dbm END tx_power_dbm
        FROM customers c LEFT JOIN packages p ON p.id=c.package_id
        JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id
        JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
        JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
        WHERE c.id IN (${chunk.map(()=>"?").join(",")}) AND ${VERIFIED_CUSTOMER_ONU_SQL}${scoped}`)
        .bind(...chunk,scope.allBranches?1:0,scope.staffId,...scopeArgs).all<StoredOpticalRow>();
      if(!read.success)return null;
      for(const row of read.results||[]){
        const status=row.status?.trim().toLowerCase();
        const state:BillingRosterOnu["state"]=!row.fresh?"stale":status==="online"||status==="offline"||status==="los"?status:"unknown";
        views.set(row.customer_id,{olt_name:row.olt_name,pon_port_key:row.pon_port_key,onu_key:row.onu_key,last_seen_at:row.last_seen_at,
          state,router_vlan_id:row.router_vlan_id??null,rx_power_dbm:row.rx_power_dbm,tx_power_dbm:row.tx_power_dbm});
      }
    }
    return views;
  }catch{
    return null;
  }
}
