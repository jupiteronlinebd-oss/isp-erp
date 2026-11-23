/**
 * Authenticated Router Agent discovery ingestion. Passive RouterOS neighbor/ARP
 * evidence only: never assume an ARP entry is an OLT, and never change RouterOS.
 * Inventory matches use the authenticated router location and advertised identity.
 */
type RecordIn={source?:unknown;address?:unknown;mac?:unknown;identity?:unknown;platform?:unknown;interface?:unknown};
type RouterScope={branch_id:number|null;pop_id:number|null};
type Device={id:number;device_type:string;ip_address:string|null;management_host:string|null;mac_address:string|null;branch_id:number|null;pop_id:number|null};
const bounded=(v:unknown,n:number)=>typeof v==="string"?v.trim().slice(0,n):"";
function validIp(v:unknown):string|null{
 const t=bounded(v,55),s=t.split(".");
 return s.length===4&&s.every(p=>/^\d{1,3}$/.test(p)&&Number(p)<=255)?s.map(Number).join("."):null;
}
function validMac(v:unknown):string|null{
 const s=bounded(v,24).replaceAll("-",":").toUpperCase();
 return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(s)?s:null;
}
function inventoryHost(value:string|null):string|null{
 const t=bounded(value,150).replace(/^https?:\/\//i,"").split("/")[0];
 const m=t.match(/^(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?$/);
 return m?validIp(m[1]):null;
}
const oltHint=/(?:\bolt\b|gpon|epon|xpon|c-data|v-sol|vsol|bdcom|ecom|richerlink|zte\s+gpon|huawei\s+ma\d)/i;
const switchHint=/(?:\bswitch\b|sw-?core|sw-?access|catalyst|crs\d|css\d)/i;
export async function recordNetworkDiscovery(db:D1Database,routerId:number,raw:unknown){
 if(!Array.isArray(raw)||raw.length>128)return {accepted:0,skipped:true};
 const router=await db.prepare("SELECT branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
   .bind(routerId).first<RouterScope>();
 if(!router)return {accepted:0,skipped:true};
 const last=await db.prepare("SELECT last_received_at FROM network_discovery_receipts WHERE router_id=?")
   .bind(routerId).first<{last_received_at:string}>();
 if(last?.last_received_at){
   const ms=Date.parse(last.last_received_at.replace(" ","T")+"Z");
   if(Number.isFinite(ms)&&Date.now()-ms<4*60*1000)return {accepted:0,throttled:true};
 }
 const found=await db.prepare(
   "SELECT id,lower(coalesce(device_type,type)) AS device_type,ip_address,management_host,mac_address,branch_id,pop_id FROM network_devices WHERE lower(coalesce(device_type,type)) IN ('olt','switch') AND lower(coalesce(status,''))!='archived' AND branch_id=? AND pop_id IS ? LIMIT 2001"
 ).bind(router.branch_id,router.pop_id).all<Device>();
 const inventory=found.results.length<=2000?found.results:[];
 const seen=new Set<string>();let accepted=0;
 const statements:D1PreparedStatement[]=[];
 const reported=new Map<string,string[]>();
 for(const rawRow of raw as RecordIn[]){
   if(!rawRow||typeof rawRow!=="object"||Array.isArray(rawRow))continue;
   const source=rawRow.source==="arp"?"arp":rawRow.source==="lldp_mndp"?"lldp_mndp":null;
   if(!source)continue;
   const address=validIp(rawRow.address);
   const mac=validMac(rawRow.mac);
   if(!address&&!mac)continue;
   const iface=bounded(rawRow.interface,64);
   const key=source+":"+(mac||"ip:"+address)+"@"+iface;
   if(seen.has(key))continue;
   seen.add(key);
   const identity=bounded(rawRow.identity,120);
   const platform=bounded(rawRow.platform,120);
   const match=inventory.filter(d=>(address&&(validIp(d.ip_address)===address||inventoryHost(d.management_host)===address))||
     (mac&&validMac(d.mac_address)===mac));
   const unique=match.length===1?match[0]:null;
   const words=identity+" "+platform;
   const hint: "olt"|"switch"|"unknown"=unique?(unique.device_type==="olt"?"olt":"switch"):oltHint.test(words)?"olt":switchHint.test(words)?"switch":"unknown";
   const evidence=unique?"inventory_match":source==="arp"?"arp_unverified":hint==="unknown"?"neighbor_unverified":"advertised_hint";
   statements.push(db.prepare(
     "INSERT INTO network_discovery_candidates(router_id,neighbor_key,source,device_type_hint,identity,platform,management_ip,mac_address,local_interface,oui,device_id,evidence) "+
     "VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(router_id,neighbor_key) DO UPDATE SET "+
     "source=excluded.source,device_type_hint=excluded.device_type_hint,identity=excluded.identity,platform=excluded.platform,management_ip=excluded.management_ip,"+
     "mac_address=excluded.mac_address,local_interface=excluded.local_interface,oui=excluded.oui,device_id=excluded.device_id,evidence=excluded.evidence,"+
     "last_seen_at=datetime('now'),seen_count=network_discovery_candidates.seen_count+1"
   ).bind(routerId,key,source,hint,identity||null,platform||null,address,mac,iface||null,mac?mac.slice(0,8):null,unique?.id??null,evidence));
   if(source==="lldp_mndp"&&address&&mac){
     const peers=reported.get(address)||[];
     peers.push(key);
     reported.set(address,peers);
   }
   accepted++;
 }
 // Only persist a router association when both the device and its location
 // are unambiguous. An operator-removed association stays removed on retries.
 const keys=[...reported.values()].filter(peers=>peers.length===1).flat();
 if(keys.length)statements.push(db.prepare(`INSERT INTO network_device_router_links(device_id,router_id)
   SELECT DISTINCT d.id,r.id FROM network_discovery_candidates c
   JOIN network_devices d ON d.id=c.device_id JOIN erp_mikrotik_routers r ON r.id=c.router_id
   WHERE r.id=? AND r.is_active=1 AND r.branch_id=d.branch_id AND r.pop_id IS d.pop_id
   AND c.neighbor_key IN (SELECT value FROM json_each(?)) AND c.source='lldp_mndp' AND c.ignored_at IS NULL
   AND lower(coalesce(d.status,''))<>'archived' AND (c.management_ip=d.ip_address OR c.management_ip=d.management_host)
   AND ((c.mac_address=upper(replace(trim(d.mac_address),'-',':'))) OR
       (nullif(trim(d.mac_address),'') IS NULL AND lower(trim(d.name))=lower(c.identity)))
   AND NOT EXISTS(SELECT 1 FROM network_devices other WHERE other.id<>d.id AND other.branch_id=d.branch_id AND other.pop_id IS d.pop_id
       AND lower(coalesce(other.status,''))<>'archived' AND (other.ip_address=c.management_ip OR other.management_host=c.management_ip
       OR upper(replace(trim(other.mac_address),'-',':'))=c.mac_address))
   AND NOT EXISTS(SELECT 1 FROM erp_mikrotik_routers other WHERE other.id<>r.id AND other.is_active=1
       AND other.branch_id=r.branch_id AND other.pop_id IS r.pop_id)
   AND NOT EXISTS(SELECT 1 FROM network_device_router_links l WHERE l.device_id=d.id AND l.removed_at IS NULL)
   ON CONFLICT(device_id,router_id) DO NOTHING`).bind(routerId,JSON.stringify(keys)));
 statements.push(db.prepare(
   "INSERT INTO network_discovery_receipts(router_id,last_received_at,last_record_count) VALUES(?,datetime('now'),?) "+
   "ON CONFLICT(router_id) DO UPDATE SET last_received_at=datetime('now'),last_record_count=excluded.last_record_count"
 ).bind(routerId,accepted));
 await db.batch(statements);
 return {accepted,skipped:false};
}
