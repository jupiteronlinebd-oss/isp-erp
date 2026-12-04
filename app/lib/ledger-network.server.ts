import {loadClientNetworkObservations} from "./online-client-monitoring.server";
import {VERIFIED_CUSTOMER_ONU_SQL} from "./verified-customer-onu.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import type {NetworkField} from "./ledger-network";
type Row=Record<string,any>;
const stamp=(s:unknown)=>{const raw=String(s??"").trim().replace(" ","T");return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(raw)?raw:raw+"Z")};
const number=(n:unknown)=>typeof n==="number"&&Number.isFinite(n);
export async function fillLedgerNetwork(db:D1Database,rows:Row[],actor:{staffId:number;allBranches:boolean},allowed:NetworkField[],request:string|null,now=Date.now()){
 const requested=new Set((request||"").slice(0,200).split(",")),keys=allowed.filter(k=>requested.has(k));
 if(!keys.length||!rows.length)return;
 const has=(k:NetworkField)=>keys.includes(k),lookup=new Map(rows.map(r=>[Number(r.id),r]));
 const put=(row:Row,k:NetworkField,v:unknown)=>{if(has(k)&&v!==null&&v!==undefined&&v!=="")(row.ledgerNetworkValues??={})[k]=v};
 if(keys.some(k=>["remoteAddress","callerMac","assignedIp","downloadRate","uploadRate"].includes(k))){
  const data=await loadClientNetworkObservations(db,[...lookup.keys()],actor,has("assignedIp"),now,false,has("callerMac"));
  for(const [id,s] of data.observations){const r=lookup.get(id);if(!r)continue;
   if(s.ip_state==="live"){put(r,"remoteAddress",s.live_pppoe_ip);put(r,"callerMac",s.live_pppoe_mac)}
   put(r,"assignedIp",s.allocated_ip);
   const t=stamp(s.rate_sampled_at);if(t<=now&&t>=now-300000){if(number(s.download_bps))put(r,"downloadRate",Number(s.download_bps)/1e6);if(number(s.upload_bps))put(r,"uploadRate",Number(s.upload_bps)/1e6)}
  }
 }
 if(!keys.some(k=>["olt","pon","opticalRx","opticalTx"].includes(k)))return;
 const scope=actor.allBranches?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,ids=[...lookup.keys()];
 for(let i=0;i<ids.length;i+=90){const batch=ids.slice(i,i+90);
  try{const result=await db.prepare(`SELECT m.customer_id,d.name AS olt,o.pon_port_key AS pon,o.rx_power_dbm AS rx,o.tx_power_dbm AS tx,o.last_seen_at
   FROM nms_onu_pppoe_mappings m JOIN customers c ON c.id=m.customer_id LEFT JOIN packages p ON p.id=c.package_id
   JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
   JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
   WHERE m.customer_id IN (${batch.map(()=>"?").join(",")}) AND ${VERIFIED_CUSTOMER_ONU_SQL}${scope}`)
   .bind(...batch,actor.allBranches?1:0,actor.staffId,...(actor.allBranches?[]:[actor.staffId])).all<Row>();
   for(const sample of result.results||[]){const r=lookup.get(Number(sample.customer_id));if(!r)continue;
    put(r,"olt",sample.olt);put(r,"pon",sample.pon);const t=stamp(sample.last_seen_at);
    if(t>=now-300000&&t<=now){if(number(sample.rx))put(r,"opticalRx",sample.rx);if(number(sample.tx))put(r,"opticalTx",sample.tx)}
   }
  }catch{/* Optional optical tables can be unavailable on a tenant. */}
 }
}
