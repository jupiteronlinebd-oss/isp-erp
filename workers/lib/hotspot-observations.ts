import {readGatewayTenant} from "./gateway-credential-vault";
import {digestHex,safeSecretEqual} from "../../app/lib/auth.server";
type ObservationEnv={DB:D1Database;HOTSPOT_RUNTIME_TENANT_ID?:string;HOTSPOT_OBSERVATION_HMAC_KEY?:string};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function ingestHotspotObservation(request:Request,env:ObservationEnv,registrationId:number){
 if(request.method!=="POST")return json({status:"method_not_allowed"},405);
 const token=/^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get("Authorization")||"")?.[1];
 if(!token||!Number.isSafeInteger(registrationId)||registrationId<1)return json({status:"unauthorized"},401);
 const key=env.HOTSPOT_OBSERVATION_HMAC_KEY;
 if(!key||!/^[a-f0-9]{64}$/i.test(key)||!env.HOTSPOT_RUNTIME_TENANT_ID)return json({status:"unavailable"},503);
 try{
  const tenantId=await readGatewayTenant(env.DB);
  if(tenantId!==env.HOTSPOT_RUNTIME_TENANT_ID)return json({status:"unavailable"},503);
  const router=await env.DB.prepare(`SELECT r.mikrotik_router_id router_id,c.token_hash FROM network_ingest_routers r
   JOIN network_ingest_credentials c ON c.router_id=r.id
   JOIN hotspot_observation_routers a ON a.router_id=r.mikrotik_router_id AND a.tenant_id=? AND a.enabled=1
   JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id AND m.is_active=1
   WHERE r.id=? AND r.is_active=1`).bind(tenantId,registrationId).first<{router_id:number;token_hash:string}>();
  if(!router||!safeSecretEqual(await digestHex(token),router.token_hash))return json({status:"unauthorized"},401);
  if((request.headers.get("Content-Type")||"").split(";")[0].trim()!=="application/json")return json({status:"invalid"},415);
  const rate=await env.DB.prepare(`INSERT INTO hotspot_observation_rate(tenant_id,router_id,minute,used) VALUES(?,?,unixepoch()/60,1)
   ON CONFLICT(tenant_id,router_id) DO UPDATE SET used=CASE WHEN excluded.minute>minute THEN 1 ELSE MIN(used+1,121) END,
   minute=MAX(minute,excluded.minute) RETURNING used`).bind(tenantId,router.router_id).first<{used:number}>();
  if(!rate||rate.used>120)return json({status:"rate_limited"},429);
  const reader=request.body?.getReader();if(!reader)return json({status:"invalid"},400);
  const buffer=new Uint8Array(2048);let n=0;
  while(true){const p=await reader.read();if(p.done)break;if(n+p.value.length>buffer.length){await reader.cancel();return json({status:"invalid"},413);}buffer.set(p.value,n);n+=p.value.length;}
  let data:Record<string,unknown>;
  try{data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,n)));}catch{return json({status:"invalid"},400);}
  if(!data||typeof data!=="object"||Array.isArray(data)||Object.keys(data).some(k=>!["event_id","hotspot_username","client_mac","nas_port_or_interface"].includes(k)))
    return json({status:"invalid"},400);
  const str=(v:unknown,l:number)=>typeof v==="string"&&v.length>=1&&v.length<=l&&v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
  if(!str(data.event_id,100)||!str(data.hotspot_username,128)||!str(data.nas_port_or_interface,100)||typeof data.client_mac!=="string"||
   !/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(data.client_mac))return json({status:"invalid"},400);
  const mac=data.client_mac.toLowerCase();
  if(mac==="00:00:00:00:00:00"||(Number.parseInt(mac.slice(0,2),16)&1))return json({status:"invalid"},400);
  const cryptoKey=await crypto.subtle.importKey("raw",Uint8Array.from(key.match(/../g)!,x=>parseInt(x,16)),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  // Tenant and customer/router identity are derived from server-authorized records.
  // No browser data, raw MAC or coordinate is persisted by this route.
  const owner=await env.DB.prepare(`SELECT h.customer_id FROM hotspot_customer_access h JOIN customers u ON u.id=h.customer_id
   WHERE h.tenant_id=? AND h.router_id=? AND h.hotspot_username=? AND h.hotspot_status='active'
    AND h.hotspot_enabled=1 AND u.archived_at IS NULL AND u.status='active'`)
   .bind(tenantId,router.router_id,data.hotspot_username).first<{customer_id:number}>();
  if(!owner)return json({status:"unmatched"},404);
  const digest=Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",cryptoKey,new TextEncoder().encode(JSON.stringify([tenantId,owner.customer_id,mac])))),x=>x.toString(16).padStart(2,"0")).join("");
  await env.DB.batch([
   env.DB.prepare(`INSERT OR IGNORE INTO hotspot_session_locations(tenant_id,router_id,customer_id,event_id,client_mac_digest,zone_id)
    SELECT ?,?,?,?,?,(SELECT id FROM hotspot_zones WHERE tenant_id=? AND router_id=? AND nas_port_or_interface=?)
    WHERE EXISTS(SELECT 1 FROM hotspot_observation_routers WHERE tenant_id=? AND router_id=? AND enabled=1)
    AND EXISTS(SELECT 1 FROM hotspot_customer_access h JOIN customers u ON u.id=h.customer_id WHERE h.tenant_id=? AND h.router_id=? AND h.customer_id=?
      AND h.hotspot_enabled=1 AND h.hotspot_status='active' AND h.hotspot_username=? AND u.archived_at IS NULL AND u.status='active')
    AND EXISTS(SELECT 1 FROM network_ingest_routers r JOIN network_ingest_credentials c ON c.router_id=r.id
      WHERE r.id=? AND r.is_active=1 AND r.mikrotik_router_id=? AND c.token_hash=?)`)
    .bind(tenantId,router.router_id,owner.customer_id,data.event_id,digest,tenantId,router.router_id,data.nas_port_or_interface,
     tenantId,router.router_id,tenantId,router.router_id,owner.customer_id,data.hotspot_username,registrationId,router.router_id,router.token_hash),
   env.DB.prepare(`INSERT OR IGNORE INTO hotspot_abuse_alerts(tenant_id,customer_id,unique_mac_count_24h,unique_zone_count_24h)
    SELECT ?,?,COUNT(DISTINCT l.client_mac_digest),COUNT(DISTINCT l.zone_id)
    FROM hotspot_session_locations l JOIN customers u ON u.id=l.customer_id
    JOIN hotspot_package_policies p ON p.tenant_id=l.tenant_id AND p.package_id=u.package_id AND p.allow_free_hotspot=1
    WHERE changes()=1 AND l.tenant_id=? AND l.customer_id=? AND l.logged_at>=unixepoch()-86400
    GROUP BY p.max_hotspot_devices HAVING COUNT(DISTINCT l.client_mac_digest)>p.max_hotspot_devices+2`)
    .bind(tenantId,owner.customer_id,tenantId,owner.customer_id)
  ]);
  return json({status:"accepted"},202);
 }catch{return json({status:"unavailable"},503);}
}

export async function pruneHotspotObservations(env:ObservationEnv){
 const tenant=await readGatewayTenant(env.DB);
 if(!tenant||tenant!==env.HOTSPOT_RUNTIME_TENANT_ID)return;
 await env.DB.prepare(`DELETE FROM hotspot_session_locations WHERE id IN
  (SELECT id FROM hotspot_session_locations WHERE tenant_id=? AND logged_at<unixepoch()-7776000 ORDER BY logged_at LIMIT 1000)`).bind(tenant).run();
}
