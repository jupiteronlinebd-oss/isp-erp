export async function routerMaintenance(db:D1Database,routerId:number,ingest=false){
 const target=ingest?"(SELECT mikrotik_router_id FROM network_ingest_routers WHERE id=?)":"?";
 try{
  return await db.prepare(`SELECT p.paused,p.revision FROM router_maintenance_policies p
    JOIN reseller_wallet_installation i ON i.tenant_id=p.tenant_id WHERE p.router_id=${target}`)
    .bind(routerId).first<{paused:number;revision:number}>()??{paused:0,revision:0};
 }catch(error){
  if(String(error).includes("no such table: router_maintenance_policies"))return {paused:0,revision:0};
  throw error;
 }
}
