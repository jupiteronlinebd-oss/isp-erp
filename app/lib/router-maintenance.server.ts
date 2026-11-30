import {deliveryPolicy} from "./router-delivery.server";
import {readConflictPolicy} from "./router-conflict.server";
export async function routerMaintenance(db:D1Database,routerId:number,ingest=false,agentDelivery=false){
 if(agentDelivery&&await readConflictPolicy(db,routerId,ingest))return {paused:1,revision:0,outage_delay_minutes:null,manual:null};
 const delivery=agentDelivery?await deliveryPolicy(db,routerId,ingest):null;
 const manual=delivery?.mode==="manual"?delivery:null;
 const target=ingest?"(SELECT mikrotik_router_id FROM network_ingest_routers WHERE id=?)":"?";
 try{
  const policy=await db.prepare(`SELECT p.paused,p.revision,p.outage_delay_minutes FROM router_maintenance_policies p
    JOIN reseller_wallet_installation i ON i.tenant_id=p.tenant_id WHERE p.router_id=${target}`)
    .bind(routerId).first<{paused:number;revision:number;outage_delay_minutes:number|null}>()??{paused:0,revision:0,outage_delay_minutes:null};
  return {...policy,manual};
 }catch(error){
  if(String(error).includes("no such table: router_maintenance_policies"))return {paused:0,revision:0,outage_delay_minutes:null,manual:null};
  throw error;
 }
}
