/**
 * Router-wise, read-only LLDP/MNDP OLT discovery.
 * HTTPS Router Agent observations are hints, not proof of an optical link.
 * Never mutate network_ingest_device_map, device credentials, or RouterOS state.
 */
type Neighbor = {
  address?:unknown; mac?:unknown; identity?:unknown; interface?:unknown; platform?:unknown;
  ["mac-address"]?:unknown;
};
type Device = {id:number; management_host:string|null; ip_address:string|null; branch_id:number|null; pop_id:number|null};
type Router = {id:number;branch_id:number|null;pop_id:number|null};
const candidatePattern=/(?:\bolt\b|\bgpon\b|\bepon\b|\bxpon\b|\bvsol\b|\becom\b|\bbdcom\b|c-data|syrotech|richerlink|fiberhome)/i;
const limited=(value:unknown,n:number)=>typeof value==="string"?value.trim().slice(0,n):"";
function ipv4(value:unknown):string {
 // Inventory may use a management endpoint like 103.137.40.65:170,
 // whereas LLDP reports a bare IP. Ports do not identify an LLDP peer.
 let text=limited(value,160).replace(/^https?:\/\//i,"").split("/")[0];
 const endpoint=text.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
 if(endpoint){
   if(Number(endpoint[2])<1||Number(endpoint[2])>65535)return "";
   text=endpoint[1];
 }
 const groups=text.split(".");
 if(groups.length!==4||groups.some(x=>!/^\d{1,3}$/.test(x)||Number(x)>255))return "";
 return groups.map(Number).join(".");
}
function mac(value:unknown):string {
 const t=limited(value,40).replaceAll("-",":").toUpperCase();
 return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(t)?t:"";
}
function inSameScope(router:Router,device:Device):boolean {
 // Never infer mapping across branches or explicitly distinct POPs.
 if(router.branch_id===null||device.branch_id===null)return router.branch_id===device.branch_id;
 return router.branch_id===device.branch_id &&
   (router.pop_id===null||device.pop_id===null||router.pop_id===device.pop_id);
}
export async function recordRouterOltNeighbors(db:D1Database,routerId:number,raw:unknown):Promise<void>{
 if(!Array.isArray(raw)||raw.length>128)return;
 // Reports from the existing Router Agent may arrive every 10 seconds.
 // Persist the same read-only discovery at most once per five minutes.
 const previous=await db.prepare("SELECT last_received_at FROM olt_router_discovery_runs WHERE router_id=?")
   .bind(routerId).first<{last_received_at:string}>();
 if(previous?.last_received_at){
   const iso=previous.last_received_at.replace(" ","T")+"Z";
   if(Date.now()-Date.parse(iso)<5*60*1000)return;
 }
 const router=await db.prepare("SELECT id,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
   .bind(routerId).first<Router>();
 if(!router)return;
 const inventory=await db.prepare("SELECT id,management_host,ip_address,branch_id,pop_id FROM network_devices WHERE device_type='olt' OR (device_type IS NULL AND lower(type)='olt') LIMIT 1500").all<Device>();
 const permitted=(inventory.results||[]).filter(d=>inSameScope(router,d));
 const seen=new Set<string>();
 const rows:any[]=[];
 for(const item of raw as Neighbor[]){
   if(!item||typeof item!=="object"||Array.isArray(item))continue;
   const address=ipv4(item.address);
   const macAddress=mac(item.mac??item["mac-address"]);
   const identity=limited(item.identity,120);
   const platform=limited(item.platform,120);
   const iface=limited(item.interface,64);
   if(!address&&!macAddress)continue;
   // A legacy device-local IP is more discriminating than a shared public
   // host with multiple management ports. Never guess from a shared host IP.
   const directHits=address?permitted.filter(d=>ipv4(d.ip_address)===address):[];
   const hits=directHits.length?directHits:address?permitted.filter(d=>ipv4(d.management_host)===address):[];
   const confirmed=hits.length===1?hits[0]:null;
   // A generic Ethernet peer is not identified as an OLT merely because
   // it has ARP/LLDP presence. Unregistered hints require an OLT-specific
   // advertisement; non-OLT neighbors are discarded.
   if(!hits.length&&!candidatePattern.test(identity+" "+platform))continue;
   const neighborKey=(macAddress?"mac:"+macAddress:"ip:"+address)+"@"+iface;
   if(seen.has(neighborKey))continue;
   seen.add(neighborKey);
   rows.push({routerId,neighborKey,deviceId:confirmed?.id??null,
     ip:address||null,macAddress:macAddress||null,identity:identity||null,
     platform:platform||null,iface:iface||null,
     basis:hits.length>1?"ambiguous_ip":confirmed?"management_ip":"candidate"});
 }
 const commands=rows.map(v=>db.prepare(
   "INSERT INTO olt_router_observations(router_id,neighbor_key,device_id,management_ip,mac_address,advertised_identity,advertised_platform,local_interface,match_basis) "+
   "VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(router_id,neighbor_key) DO UPDATE SET "+
   "device_id=excluded.device_id,management_ip=excluded.management_ip,mac_address=excluded.mac_address,"+
   "advertised_identity=excluded.advertised_identity,advertised_platform=excluded.advertised_platform,"+
   "local_interface=excluded.local_interface,match_basis=excluded.match_basis,last_seen_at=datetime('now'),"+
   "seen_count=olt_router_observations.seen_count+1"
 ).bind(v.routerId,v.neighborKey,v.deviceId,v.ip,v.macAddress,v.identity,v.platform,v.iface,v.basis));
 commands.push(db.prepare(
   "INSERT INTO olt_router_discovery_runs(router_id,last_received_at,last_neighbor_count) VALUES(?,datetime('now'),?) "+
   "ON CONFLICT(router_id) DO UPDATE SET last_received_at=datetime('now'),last_neighbor_count=excluded.last_neighbor_count"
 ).bind(routerId,rows.length));
 await db.batch(commands);
}
