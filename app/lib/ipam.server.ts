import type { StaffSession } from "./auth.server";
import { categories, emptyIp, ipv4, ipType, dotted, subnetRange, ipamFreshMs, type Category, type IpamSource, type IpObservation, type MapRow } from "./ipam";
import { routerCollection, type CollectionPolicy } from "./mikrotik-collection.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import {saveIpamObservations} from "./db";

const prefix = "network.ipam.";
const permit = prefix+"enabled.";

export const unrestricted = (session:StaffSession) => ["admin","super_admin"].includes(session.role);
export const inventoryScope = (column:string) => `(?=1 OR EXISTS(SELECT 1 FROM erp_mikrotik_routers m
  JOIN staff_branch_scopes s ON s.branch_id=m.branch_id AND (s.pop_id IS NULL OR s.pop_id=m.pop_id)
  WHERE m.id=${column} AND m.is_active=1 AND s.staff_id=?))`;
export const scopeArgs = (session:StaffSession) => [unrestricted(session)?1:0,session.staffId];
export const sourceSql = `SELECT t.id,t.name,coalesce(t.last_seen_at,c.last_seen_at) AS last_seen_at,m.id AS inventory_id,
  EXISTS(SELECT 1 FROM settings WHERE key='${permit}'||t.id AND value='1') AS enabled
  FROM network_ingest_routers t LEFT JOIN erp_mikrotik_routers m ON m.id=t.mikrotik_router_id
  LEFT JOIN network_ingest_credentials c ON c.router_id=t.id WHERE t.is_active=1
  AND (t.mikrotik_router_id IS NULL OR m.is_active=1) AND ${inventoryScope("t.mikrotik_router_id")}`;
export async function listIpamSources(db:D1Database,s:StaffSession) {
  return (await db.prepare(sourceSql+" ORDER BY enabled DESC,t.name,t.id").bind(...scopeArgs(s)).all<IpamSource>()).results;
}
export async function ipamEnabled(db:D1Database,id:number) {
  return !!await db.prepare("SELECT 1 FROM settings WHERE key=? AND value='1'").bind(permit+id).first();
}
export const ipamJson = (value:unknown,status=200) => Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
export async function configureIpam(db:D1Database,s:StaffSession,id:number,enabled:boolean,expected:boolean) {
  const target=db.prepare(`WITH target AS (${sourceSql} AND t.id=?)
    INSERT INTO settings(key,value) SELECT ?,? FROM target WHERE enabled=?
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`)
    .bind(...scopeArgs(s),id,permit+id,enabled?"1":"0",expected?1:0);
  const [result]=await db.batch([target,db.prepare(`INSERT INTO ipam_audit(router_id,action,detail,staff_id,created_at)
    SELECT ?,'collection',?,?,? WHERE changes()=1`).bind(id,JSON.stringify({enabled}),s.staffId,Date.now())]);
  return result.meta.changes===1?ipamJson({success:true,enabled}):ipamJson({error:"Router scope or selection changed. Refresh and try again."},409);
}

type RecordValue = Record<string,unknown>;
function object(v:unknown):v is RecordValue {return !!v && typeof v==="object" && !Array.isArray(v);}
function text(v:unknown,max:number) {return typeof v==="string" && v.length<=max && !/[\u0000-\u001f]/.test(v)?v.trim():"";}
function add<T>(list:T[],value:T) {if(value!=="" && !list.includes(value))list.push(value);}
function readPair(value:unknown,rate:boolean) {
  const pair=text(value,80).split("/");
  if(pair.length!==2)return null;
  const values=pair.map(n=>{
    const m=rate?/^(\d+(?:\.\d+)?)\s*([kmg]?)\s*(?:bps)?$/i.exec(n.trim()):/^(\d+)$/.exec(n);
    if(!m)return NaN;
    return Number(m[1])*({k:1e3,m:1e6,g:1e9}[(m[2]||"").toLowerCase() as "k"|"m"|"g"]||1);
  });
  return values.every(n=>Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER)?values:null;
}


function items(input:RecordValue,key:string,max:number):RecordValue[] {
  const value=input[key];
  if(value===undefined || (object(value)&&Object.keys(value).length===0))return [];
  if(!Array.isArray(value)||value.length>max||!value.every(object))throw new Error("Invalid "+key);
  return value;
}
function mac(value:unknown){
  const m=text(value,17).toUpperCase();
  return /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(m)&&m!=="00:00:00:00:00:00"?m:"";
}
export function parseIpamReport(input:RecordValue,policy:CollectionPolicy):IpObservation[]|null{
  try {
    const rows=new Map<string,IpObservation>();
    function identity(item:RecordValue,source:string){
      const ip=text(item.ip,15),n=ipv4(ip);
      if(n===null||n<2**24||n>=224*2**24)throw new Error("Invalid host");
      const row=rows.get(ip)??emptyIp(ip);
      rows.set(ip,row);add(row.sources,source);add(row.macs,mac(item.mac));
      add(row.interfaces,text(item.iface,120));
      if(typeof item.vlan==="number"&&Number.isInteger(item.vlan)&&item.vlan>=1&&item.vlan<=4094)add(row.vlans,item.vlan);
      return row;
    }
    for(const item of items(input,"arp",48)){
      const row=identity(item,"ARP"),state=text(item.state,16).toLowerCase();
      if(state==="reachable")row.reach="online";
      if(state==="failed"&&row.reach!=="online")row.reach="offline";
    }
    for(const item of items(input,"dhcp",48)){
      if(item.status!=="bound")continue;
      const row=identity(item,"DHCP");add(row.dhcp,text(item.host,128));
    }
    for(const item of items(input,"ppp",48)){
      const user=text(item.user,128);if(!user)throw new Error("Missing PPPoE identity");
      const row=identity(item,"PPPoE");add(row.users,user);row.reach="online";
    }
    if(rows.size>32)return null;
    const ranges=items(input,"networks",64).map(item=>subnetRange(item.cidr)).filter(r=>r!==null).sort((a,b)=>b.bits-a.bits);
    const seenQueues=new Set<string>(),marks=new Map<string,Map<string,number|null>>();
    if(policy.graph){
      for(const item of items(input,"queues",64)){
        const row=rows.get(text(item.ip,15));if(!row)continue;
        if(typeof item.mark!=="string")continue;
        const mark=item.mark.trim().toUpperCase() as Category|"";
        if(mark!==""&&!categories.includes(mark))continue;
        const key=row.ip+"/"+mark;
        if(seenQueues.has(key)){
          if(mark)delete row.bytes[mark];else {row.tx=null;row.rx=null;}
          continue;
        }
        seenQueues.add(key);
        const pair=readPair(mark?item.bytes:item.rate,!mark);
        if(!pair)continue;
        if(!mark)[row.tx,row.rx]=pair;
        else if(Number.isSafeInteger(pair[0]+pair[1]))row.bytes[mark]=pair[0]+pair[1];
      }
      for(const item of items(input,"mangle",64)){
        const row=rows.get(text(item.ip,15)),mark=text(item.mark,16).toUpperCase() as Category;
        if(!row||!categories.includes(mark)||!["src","dst"].includes(String(item.dir)))continue;
        const count=typeof item.bytes==="string"&&/^\d+$/.test(item.bytes)?Number(item.bytes):item.bytes;
        if(typeof count!=="number"||!Number.isSafeInteger(count)||count<0)continue;
        const key=row.ip+"/"+mark,dir=String(item.dir),group=marks.get(key)??new Map();
        group.set(dir,group.has(dir)?null:count);marks.set(key,group);
      }
    }
    for(const row of rows.values()){
      const n=ipv4(row.ip)!;
      row.subnet=ranges.find(r=>n>=r.first&&n<=r.last)?.cidr??(row.users.length?row.ip+"/32":null);
      for(const mark of categories){
        const group=marks.get(row.ip+"/"+mark);
        if(!group||row.bytes[mark]!==undefined||[...group.values()].includes(null))continue;
        const sum=[...group.values()].reduce<number>((a,b)=>a+(b??0),0);
        if(Number.isSafeInteger(sum))row.bytes[mark]=sum;
      }
      if((row.tx??0)>0||(row.rx??0)>0)row.reach="online";
      row.conflict=row.macs.length>1||row.users.length>1;
      for(const values of [row.macs,row.users,row.interfaces,row.sources,row.dhcp])values.sort();
      row.vlans.sort((a,b)=>a-b);
    }
    return [...rows.values()];
  }catch{return null;}
}

export async function recordIpam(db:D1Database,id:number,input:RecordValue,at:number,eventId:string,heartbeatAt:string){
  const policy=await routerCollection(db,"telemetry",id);
  if(!policy.discovery||!await ipamEnabled(db,id))return null;
  const rows=parseIpamReport(input,policy);
  if(!rows)return null;
  return saveIpamObservations(db,id,permit+id,Math.min(at,Date.now()),rows,eventId,heartbeatAt);
}

type StoredRow={
  display_name:string|null;manual:number;fixed:number;removed:number;revision:number;router_state:string;router_note:string|null;expires_at:number;
  ip_address:string;ip_number:number;observed_at:number|null;seen_at:number|null;reach:IpObservation["reach"];subnet:string|null;latency_ms:number|null;
  macs:string;interfaces:string;vlans:string;users:string;dhcp:string;sources:string;conflict:number;rx_bps:number|null;tx_bps:number|null
} & Partial<Record<`${Lowercase<Category>}_bytes`,number|null>>;
function present(row:StoredRow,cutoff:number,graph:boolean):MapRow{
  const stale=row.seen_at!==null&&row.seen_at<cutoff;
  const result:MapRow={...emptyIp(row.ip_address),seen:row.seen_at===null?null:new Date(row.seen_at).toISOString(),stale,subnet:row.subnet,
    displayName:row.display_name||"",manual:!!row.manual,fixed:!!row.fixed,removed:!!row.removed,revision:row.revision||0,
    routerState:["dispatch","queued","claimed"].includes(row.router_state)&&row.expires_at<Date.now()?"unconfirmed":row.router_state||"none",routerNote:row.router_note||"",
    reach:stale?"unknown":row.reach,conflict:!stale&&Boolean(row.conflict),macs:JSON.parse(row.macs),interfaces:JSON.parse(row.interfaces),
    vlans:JSON.parse(row.vlans),users:JSON.parse(row.users),dhcp:JSON.parse(row.dhcp),sources:JSON.parse(row.sources)};
  if(!stale&&graph){
    result.rx=row.rx_bps;result.tx=row.tx_bps;
    for(const category of categories){
      const value=row[(category.toLowerCase()+"_bytes") as `${Lowercase<Category>}_bytes`];
      if(value!=null)result.bytes[category]=value;
    }
  }
  return result;
}
export type IpamProbeReader=(cutoff:string)=>Promise<{destination_ip:string|null;latency_ms:number;source_timestamp:string}[]>;
export async function readIpam(db:D1Database,s:StaffSession,id:number,params:URLSearchParams,managed=true,readProbes?:IpamProbeReader){
  const source=await db.prepare(sourceSql+" AND t.id=?").bind(...scopeArgs(s),id).first<IpamSource>();
  if(!source)return ipamJson({error:"Router unavailable in your Branch/POP."},404);
  const policy=await routerCollection(db,"telemetry",id);
  const now=Date.now(),cutoff=source.enabled&&policy.discovery?now-ipamFreshMs:now+1;
  const midnight=Math.floor((now+21600000)/86400000)*86400000-21600000;
  const today=params.get("today")==="1",kind=params.get("kind")||"all";
  if(!["public","private","all"].includes(kind))return ipamJson({error:"Invalid IP type."},400);
  const start=today?Math.min(midnight,now-ipamFreshMs):now-ipamFreshMs;
  const removed=params.get("removed")==="1";
  const managedTable=managed?"ipam_managed_addresses":
    "(SELECT NULL router_id,NULL ip_number,NULL ip_address,NULL ip_type,NULL display_name,0 manual,0 fixed,0 removed,0 revision,NULL router_state,NULL router_note,0 expires_at WHERE 0)";
  const cte=`WITH evidence AS (
   SELECT h.value n,max(json_extract(e.ipam_hosts,'$[0]')) at FROM network_ingest_events e,json_each(e.ipam_hosts,'$[1]') h
   WHERE e.router_id=? AND e.received_at>=datetime(?/1000,'unixepoch') AND e.ipam_hosts IS NOT NULL GROUP BY h.value
   ${today?`UNION ALL SELECT CAST(h.key AS INTEGER),h.value FROM ipam_daily_presence d,json_each(d.hosts) h
     WHERE d.router_id=? AND d.day>=? AND h.value>=?`:""}),
   confirmations AS MATERIALIZED (SELECT n,max(at) at FROM evidence GROUP BY n),
   addresses AS (
     SELECT o.ip_number,o.ip_address,o.ip_type FROM ipam_observations o WHERE o.router_id=? ${kind==="all"?"":"AND o.ip_type=?"}
     UNION ALL SELECT m.ip_number,m.ip_address,m.ip_type FROM ${managedTable} m WHERE m.router_id=? ${kind==="all"?"":"AND m.ip_type=?"}
       AND (m.manual=1 OR m.fixed=1 OR m.removed=1 OR m.display_name<>'') AND NOT EXISTS(
       SELECT 1 FROM ipam_observations o WHERE o.router_id=m.router_id AND o.ip_number=m.ip_number)),
   observed AS (SELECT a.*,o.observed_at,max(o.observed_at,coalesce(c.at,0)) seen_at,o.subnet,coalesce(o.reach,'unknown') reach,
     coalesce(o.macs,'[]') macs,coalesce(o.interfaces,'[]') interfaces,coalesce(o.vlans,'[]') vlans,coalesce(o.users,'[]') users,
     coalesce(o.dhcp,'[]') dhcp,coalesce(o.sources,'[]') sources,o.conflict,o.rx_bps,o.tx_bps,o.latency_ms,
     o.iig_bytes,o.bdix_bytes,o.ggc_bytes,o.fna_bytes,o.cdn_bytes,m.display_name,m.manual,m.fixed,m.removed,m.revision,m.router_state,m.router_note,m.expires_at
     FROM addresses a LEFT JOIN ipam_observations o ON o.router_id=? AND o.ip_number=a.ip_number
     LEFT JOIN ${managedTable} m ON m.router_id=? AND m.ip_number=a.ip_number
     LEFT JOIN confirmations c ON c.n=a.ip_number WHERE coalesce(m.removed,0)=?) `;
  const typed=kind==="all"?[id]:[id,kind];
  const base:(string|number)[]=[id,start,...(today?[id,Math.floor(start/86400000),start]:[]),...typed,...typed,id,id,Number(removed)];
  const where=today?"seen_at>=?":"1=1", filterArgs=today?[midnight]:[];
  if(params.get("view")==="summary"){
    const stats=await db.prepare(cte+`SELECT count(*) total,
      count(*) FILTER(WHERE seen_at>=? AND reach='online') online,count(*) FILTER(WHERE seen_at>=? AND reach='offline') offline,
      count(*) FILTER(WHERE seen_at>=? AND conflict=1) conflicts,sum(rx_bps+tx_bps) FILTER(WHERE seen_at>=? AND conflict=0) rate
      FROM observed WHERE `+where).bind(...base,cutoff,cutoff,cutoff,cutoff,...filterArgs).first<{total:number;online:number;offline:number;conflicts:number;rate:number|null}>();
    const last=await db.prepare(`SELECT max(at) at FROM (
      SELECT (SELECT json_extract(ipam_hosts,'$[0]') FROM network_ingest_events WHERE router_id=? AND ipam_hosts IS NOT NULL ORDER BY received_at DESC LIMIT 1) at
      UNION ALL SELECT max(last_seen) FROM ipam_daily_presence WHERE router_id=?)`).bind(id,id).first<{at:number|null}>();
    return ipamJson({success:true,managementReady:managed,...stats,rate:policy.graph?stats?.rate:null,lastReport:last?.at?new Date(last.at).toISOString():null,
      enabled:!!source.enabled,discovery:policy.discovery,heartbeat:source.last_seen_at});
  }
  const q=(params.get("q")||"").trim().toLowerCase().slice(0,100),exact=ipv4(q);
  const search=!q?"":exact!==null?" AND ip_number=?":` AND (instr(lower(coalesce(display_name,'')||' '||ip_address||' '||macs||' '||interfaces||' '||vlans||' '||users||' '||dhcp),?)>0)`;
  const requested=Number(params.get("page")||1);
  if(!Number.isSafeInteger(requested)||requested<1||requested>100000)return ipamJson({error:"Invalid page."},400);
  const args=[...base,...filterArgs,...(q?[exact??q]:[])];
  // One extra row determines whether Next is available; no second count over search results.
  const records=await db.prepare(cte+"SELECT * FROM observed WHERE "+where+search+" ORDER BY ip_number LIMIT 51 OFFSET ?")
    .bind(...args,(requested-1)*50).all<StoredRow>();
  const rows=records.results.slice(0,50).map(row=>present(row,cutoff,policy.graph));
  const stale=rows.filter(r=>r.stale);
  if(stale.length){
    const confirmed=await db.prepare(`SELECT n.value num,(SELECT max(json_extract(d.hosts,'$."'||n.value||'"')) FROM ipam_daily_presence d
      WHERE d.router_id=? AND d.block=n.value/256) stamp FROM json_each(?) n`)
      .bind(id,JSON.stringify(stale.map(r=>ipv4(r.ip)))).all<{num:number;stamp:number|null}>();
    const archived=new Map(confirmed.results.map(r=>[r.num,r.stamp??0]));
    for(const r of stale){const stamp=archived.get(ipv4(r.ip)!);if(stamp&&stamp>Date.parse(r.seen!))r.seen=new Date(stamp).toISOString();}
  }
  const cidrs=await db.prepare(cte+"SELECT min(ip_address) ip,subnet FROM observed GROUP BY subnet ORDER BY min(ip_number) LIMIT 64")
    .bind(...base).all<{ip:string;subnet:string|null}>();
  const windows=new Set<string>();
  for(const r of cidrs.results){
    const subnet=subnetRange(r.subnet);windows.add(subnet&&[24,30,31,32].includes(subnet.bits)?subnet.cidr:subnetRange(r.ip+"/24")!.cidr);
  }
  const manual=source.inventory_id===null?[]:(await db.prepare("SELECT network_cidr,gateway_ip FROM ip_networks WHERE router_id=? AND status='active' ORDER BY id LIMIT 64")
    .bind(source.inventory_id).all<{network_cidr:string;gateway_ip:string|null}>()).results;
  for(const r of manual){
    const subnet=subnetRange(r.network_cidr);
    if(subnet&&(kind==="all"||ipType(subnet.first)===kind))windows.add([24,30,31,32].includes(subnet.bits)?subnet.cidr:subnetRange(dotted(subnet.first)+"/24")!.cidr);
  }
  const cidr=params.get("cidr")||[...windows][0]||"",range=subnetRange(cidr);
  if(cidr&&(!range||![24,30,31,32].includes(range.bits)))return ipamJson({error:"Choose /24, /30, /31 or /32."},400);
  const grid:MapRow[]=range?(await db.prepare(cte+"SELECT * FROM observed WHERE ip_number BETWEEN ? AND ? ORDER BY ip_number")
    .bind(...base,range.low,range.high).all<StoredRow>()).results.map(r=>present(r,cutoff,policy.graph)):[];
  const hidden = managed && !removed && range && source.inventory_id!==null ? new Set((await db.prepare("SELECT ip_number FROM ipam_managed_addresses WHERE router_id=? AND removed=1 AND ip_number BETWEEN ? AND ?").bind(id,range.low,range.high).all<{ip_number:number}>()).results.map(row=>row.ip_number)) : new Set<number>();
  if(policy.ping&&source.enabled&&policy.discovery&&rows.length){
    // Reuse the existing gateway and operator-selected probe samples without scheduling any extra ping.
    const probes=readProbes?{results:await readProbes(new Date(cutoff).toISOString())}:await db.prepare(`WITH latest AS (
      SELECT destination_ip,latency_ms,source_timestamp FROM network_router_ping_samples WHERE id=(
       SELECT id FROM network_router_ping_samples WHERE router_id=? AND target_key='gateway' ORDER BY source_timestamp DESC LIMIT 1)
      UNION ALL SELECT p.destination_ip,p.latency_ms,p.source_timestamp FROM network_ping_targets t JOIN network_custom_ping_samples p ON p.id=(
       SELECT id FROM network_custom_ping_samples WHERE router_id=? AND target_key=t.target_key ORDER BY source_timestamp DESC LIMIT 1)
       WHERE t.is_enabled=1 AND (lower(t.address)=lower(p.target_address) OR lower(t.address)=lower(p.destination_ip)))
      SELECT * FROM latest WHERE source_timestamp>=? AND latency_ms IS NOT NULL ORDER BY source_timestamp`)
      .bind(id,id,new Date(cutoff).toISOString()).all<{destination_ip:string;latency_ms:number}>();
    const byIp=new Map(rows.map(r=>[r.ip,r]));
    for(const p of probes.results){const r=p.destination_ip===null?undefined:byIp.get(p.destination_ip);if(r)r.latency=p.latency_ms;}
  }
  if(source.inventory_id!==null){
    const ips=new Set(rows.map(r=>r.ip));
    if(range)for(let n=range.low;n<=range.high;n++)ips.add(dotted(n));
    const cs=unrestricted(s)?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
    const users=[...new Set(rows.filter(r=>!r.stale&&!r.conflict&&r.users.length===1).map(r=>r.users[0]))];
    if(users.length){
      const clients=await db.prepare(`SELECT c.name,c.username FROM customers c LEFT JOIN packages p ON p.id=c.package_id
        WHERE c.archived_at IS NULL AND coalesce(c.mikrotik_router_id,p.mikrotik_router_id)=?
        AND c.username IN (SELECT value FROM json_each(?))${cs}`)
        .bind(source.inventory_id,JSON.stringify(users),...(unrestricted(s)?[]:[s.staffId])).all<{username:string;name:string}>();
      const names=new Map<string,string|null>();
      for(const c of clients.results)names.set(c.username,names.has(c.username)?null:c.name);
      for(const r of rows)if(!r.stale&&!r.conflict&&r.users.length===1)r.customer=names.get(r.users[0])??undefined;
    }
    const allocations=await db.prepare(`SELECT a.ip_address,a.status,c.name,c.username FROM ip_address_allocations a JOIN ip_networks n ON n.id=a.network_id
      LEFT JOIN customers c ON c.id=a.customer_id AND c.archived_at IS NULL AND a.status='allocated'
      AND coalesce(c.mikrotik_router_id,(SELECT p.mikrotik_router_id FROM packages p WHERE p.id=c.package_id))=n.router_id${cs}
      WHERE n.router_id=? AND a.ip_address IN (SELECT value FROM json_each(?)) ORDER BY CASE a.status WHEN 'released' THEN 0 ELSE 1 END`)
      .bind(...(unrestricted(s)?[]:[s.staffId]),source.inventory_id,JSON.stringify([...ips])).all<{ip_address:string;status:string;name:string|null;username:string|null}>();
    const gridByIp=new Map(grid.map(r=>[r.ip,r])),pageByIp=new Map(rows.map(r=>[r.ip,r]));
    for(const a of allocations.results){
      const n=ipv4(a.ip_address);if(n===null||(kind!=="all"&&ipType(n)!==kind))continue;
      if(!removed&&!hidden.has(n)&&range&&n>=range.low&&n<=range.high&&!gridByIp.has(a.ip_address)){
        const row={...emptyIp(a.ip_address),seen:null,stale:false};grid.push(row);gridByIp.set(row.ip,row);
      }
      for(const r of [gridByIp.get(a.ip_address),pageByIp.get(a.ip_address)])if(r){
        r.allocation=a.status;r.allocatedClient=a.name??undefined;
      }
    }
  }
  if(range&&manual.length&&!removed){
    const registry=manual.map(n=>({range:subnetRange(n.network_cidr),gateway:n.gateway_ip}));
    const known=new Set(grid.map(r=>r.ip));
    for(let n=range.low;n<=range.high;n++){
      const ip=dotted(n);if(hidden.has(n)||known.has(ip)||(kind!=="all"&&ipType(n)!==kind))continue;
      const plan=registry.find(p=>p.range&&n>=p.range.low&&n<=p.range.high);
      if(plan)grid.push({...emptyIp(ip),stale:false,seen:null,allocation:registry.some(p=>p.gateway===ip)?"reserved":"released"});
    }
  }
  return ipamJson({success:true,rows,grid: grid.map(({ip,reach,conflict,stale,allocation,seen,manual,fixed})=>({ip,reach,conflict,stale,allocation,seen,manual,fixed})),
    cidr:range?.cidr??"",subnets:[...windows],page:requested,hasNext:records.results.length>50});
}
