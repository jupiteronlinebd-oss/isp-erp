import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "../lib/auth.server";
import { installationTenant } from "../lib/installation-identity.server";
import { oracleRecordedHistoryMode, pinOraclePrimaryReader, type OracleHistoryEnv } from "../lib/oracle-history.server";
import { readOracleTrafficSeries } from "../lib/oracle-traffic-series.server";

type DeviceType = "mikrotik" | "olt" | "switch";
const types: DeviceType[] = ["mikrotik", "olt", "switch"];
const permission = {mikrotik:"network.mikrotik.view",olt:"network.olt.view",switch:"network.switch.view"} as const;
const respond = (data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const csvCell=(value:unknown)=>{const raw=String(value??"");const safe=/^\s*[=+@-]/.test(raw)?"'"+raw:raw;return '"'+safe.replaceAll('"','""')+'"';};
const isAdmin = (s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const canView=(s:StaffSession,t:DeviceType)=>isAdmin(s)||hasPermission(s,permission[t]);
const getType=(v:unknown):DeviceType|null=>types.includes(v as DeviceType)?v as DeviceType:null;
const safeName=(x:unknown,max=80)=>typeof x==="string"&&x.trim()&&x.trim().length<=max&&!/[\u0000-\u001f]/.test(x)?x.trim():"";
const validId=(x:unknown)=>Number.isSafeInteger(Number(x))&&Number(x)>0?Number(x):null;

async function devices(db:D1Database,s:StaffSession,type:DeviceType,tenant?:string){
 const admin=isAdmin(s)?1:0;
 if(type==="mikrotik"){
  if(tenant!==undefined){
   const result=await db.prepare("SELECT r.id,r.name FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers owner WHERE owner.router_id=r.mikrotik_router_id AND owner.tenant_id<>?) AND (?=1 OR (m.id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))) ORDER BY r.name LIMIT 500").bind(tenant,admin,s.staffId).all<{id:number;name:string}>();
   return result.results;
  }
  const result=await db.prepare("SELECT r.id,r.name FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE (?=1 OR (m.id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))) ORDER BY r.name LIMIT 500").bind(admin,s.staffId).all<{id:number;name:string}>();
  return result.results;
 }
 const result=await db.prepare("SELECT d.id,d.name FROM network_devices d WHERE d.device_type=? AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id))) ORDER BY d.name LIMIT 500").bind(type,admin,s.staffId).all<{id:number;name:string}>();
 return result.results;
}
async function interfaces(db:D1Database,type:DeviceType,id:number){
 if(type==="mikrotik"){
  const result=await db.prepare("SELECT interface_name AS name FROM network_router_link_state WHERE router_id=? AND link_type='interface' UNION SELECT interface_name AS name FROM network_traffic_samples WHERE router_id=? ORDER BY name LIMIT 300").bind(id,id).all<{name:string}>();
  return result.results.map(r=>r.name).filter(Boolean);
 }
 if(type==="olt"){
  const result=await db.prepare("SELECT DISTINCT item_key AS name FROM olt_connector_samples WHERE device_id=? AND sample_type IN ('interface','pon') ORDER BY name LIMIT 300").bind(id).all<{name:string}>();
  return result.results.map(r=>r.name).filter(Boolean);
 }
 // Switch port telemetry is not collected yet; do not invent port labels.
 return [] as string[];
}
type MeasuredInterface={name:string;last_source_timestamp:string;sample_count:number};
type ConfiguredGraph={id:number;device_type:DeviceType;device_id:number;interface_name:string;graph_title:string;enabled:number;created_by:number;created_at:string;btrc_shared:number};
async function measuredInterfaces(db:D1Database,type:DeviceType,id:number):Promise<MeasuredInterface[]>{
 if(type==="mikrotik"){
  const r=await db.prepare("SELECT interface_name AS name,MAX(source_timestamp) AS last_source_timestamp,COUNT(*) AS sample_count FROM network_traffic_samples WHERE router_id=? AND julianday(source_timestamp)>=julianday('now','-24 hours') GROUP BY interface_name ORDER BY CASE WHEN lower(interface_name)='aggregate' THEN 0 ELSE 1 END,MAX(source_timestamp) DESC LIMIT 300").bind(id).all<MeasuredInterface>();
  return r.results||[];
 }
 if(type==="olt"){
  const r=await db.prepare("SELECT item_key AS name,MAX(source_timestamp) AS last_source_timestamp,COUNT(*) AS sample_count FROM olt_connector_samples WHERE device_id=? AND sample_type IN ('interface','pon') AND rx_bps IS NOT NULL AND tx_bps IS NOT NULL AND julianday(source_timestamp)>=julianday('now','-24 hours') GROUP BY item_key ORDER BY MAX(source_timestamp) DESC LIMIT 300").bind(id).all<MeasuredInterface>();
  return r.results||[];
 }
 return [];
}
type GraphRange="hour"|"six"|"day"|"week"|"month"|"quarter"|"half"|"lifetime"|"custom";
const lookback:Record<Exclude<GraphRange,"custom"|"lifetime">,string>={
 hour:"-1 hours",six:"-6 hours",day:"-24 hours",week:"-7 days",
 month:"-30 days",quarter:"-90 days",half:"-180 days"
};
const validCalendarDate=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
type GraphWindow={range:GraphRange;from?:string;to?:string;group:"raw"|"hourly_avg"|"daily_avg"|"lifetime_avg"};
function readWindow(url:URL):GraphWindow|null{
 const range=(url.searchParams.get("range")||"day") as GraphRange;
 if(range==="lifetime")return {range,group:"lifetime_avg"};
 if(range!=="custom"&&!Object.hasOwn(lookback,range))return null;
 if(range!=="custom")return {range,group:["hour","six","day"].includes(range)?"raw":range==="week"?"hourly_avg":"daily_avg"};
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 if(!validCalendarDate(from)||!validCalendarDate(to))return null;
 const days=(Date.parse(to)-Date.parse(from))/86400000;
 if(days<0||days>365)return null;
 return {range,from,to,group:days<=7?"hourly_avg":"daily_avg"};
}
async function samples(db:D1Database,type:DeviceType,id:number,port:string,window:GraphWindow){
 if(type==="switch")return [];
 const isMikrotik=type==="mikrotik";
 const table=isMikrotik?"network_traffic_samples":"olt_connector_samples";
 const selector=isMikrotik?"router_id":"device_id",interfaceCol=isMikrotik?"interface_name":"item_key";
 const typeFilter=isMikrotik?"":" AND sample_type IN ('interface','pon') AND rx_bps IS NOT NULL AND tx_bps IS NOT NULL";
 if(window.range==="lifetime"){
  // All samples currently retained in D1; do not restrict this view to the past year.
  const baseWhere=selector+"=? AND "+interfaceCol+"=?"+typeFilter;
  const bounds=await db.prepare("SELECT MIN(julianday(source_timestamp)) AS first_day,MAX(julianday(source_timestamp)) AS last_day FROM "+table+" WHERE "+baseWhere).bind(id,port).first<{first_day:number|null;last_day:number|null}>();
  if(bounds?.first_day==null||bounds.last_day==null)return [];
  const spanDays=Math.max(0,bounds.last_day-bounds.first_day);
  const bucket=spanDays<=1?"%Y-%m-%dT%H:%M:00":spanDays<=45?"%Y-%m-%dT%H:00:00":spanDays<=730?"%Y-%m-%d":"%Y-%m";
  const bucketUnit=spanDays<=1?"minute":spanDays<=45?"hour":spanDays<=730?"day":"month";
  // Bangladesh-local averages with actual observed peaks, bounded for multi-year history.
  const sql="SELECT MIN(id) AS id,AVG(rx_bps) AS rx_bps,AVG(tx_bps) AS tx_bps,"+
   "MAX(rx_bps) AS peak_rx_bps,MAX(tx_bps) AS peak_tx_bps,COUNT(*) AS sample_count,"+
   "MIN(source_timestamp) AS source_timestamp,MAX(source_timestamp) AS last_source_timestamp,MAX(received_at) AS received_at,"+
   "strftime(?,source_timestamp,'+6 hours') AS bucket,'"+bucketUnit+"' AS bucket_unit FROM "+table+
   " WHERE "+baseWhere+" GROUP BY bucket ORDER BY bucket ASC LIMIT 2000";
  const result=await db.prepare(sql).bind(bucket,id,port).all();
  return result.results;
 }
 const isCustom=window.range==="custom";
 const timeFilter=isCustom
  ?" AND julianday(source_timestamp)>=julianday(?,'-6 hours') AND julianday(source_timestamp)<julianday(?,'+1 day','-6 hours')"
  :" AND julianday(source_timestamp)>=julianday('now',?)";
 const params:Array<number|string>=isCustom?[id,port,window.from!,window.to!]:[id,port,lookback[window.range as Exclude<GraphRange,"custom"|"lifetime">]];
 const where=selector+"=? AND "+interfaceCol+"=?"+typeFilter+timeFilter;
 if(window.group==="raw"){
  const query="SELECT id,rx_bps,tx_bps,source_timestamp,received_at,1 AS sample_count,rx_bps AS peak_rx_bps,tx_bps AS peak_tx_bps FROM "+table+
   " WHERE "+where+" ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 3000";
  const result=await db.prepare(query).bind(...params).all();
  return result.results.reverse();
 }
 // Older trends use server-side hourly/daily averages and maxima; no synthetic samples.
 // At most 366 buckets reach the mobile browser, regardless of number of recorded samples.
 const bucket=window.group==="hourly_avg"?"%Y-%m-%dT%H:00:00":"%Y-%m-%d";
 const bucketUnit=window.group==="hourly_avg"?"hour":"day";
 const query="SELECT MIN(id) AS id,AVG(rx_bps) AS rx_bps,AVG(tx_bps) AS tx_bps,"+
  "MAX(rx_bps) AS peak_rx_bps,MAX(tx_bps) AS peak_tx_bps,COUNT(*) AS sample_count,"+
  "MIN(source_timestamp) AS source_timestamp,MAX(received_at) AS received_at,"+
  "strftime('"+bucket+"',source_timestamp) AS bucket,'"+bucketUnit+"' AS bucket_unit FROM "+table+
  " WHERE "+where+" GROUP BY bucket ORDER BY bucket ASC LIMIT 500";
 const result=await db.prepare(query).bind(...params).all();
 return result.results;
}

async function oracleSeries(env:AuthEnv & OracleHistoryEnv,request:Request,s:StaffSession,id:number,port:string,window:GraphWindow,need?:string){
 const tenant=await installationTenant(env);
 if(!(await devices(env.DB,s,"mikrotik",tenant)).some(d=>Number(d.id)===id))throw respond({success:false,error:"Device unavailable or out of scope"},403);
 const checkScope=async()=>{
   // Copy method/headers into a distinct request without cloning a consumed POST
   // body. Session verification uses canonical session/IP headers, never that body.
   const current=await getStaffSession(env,new Request(request.url,{method:request.method,headers:request.headers}));
   if(!current||current.staffId!==s.staffId||!canView(current,"mikrotik")||
     need&&!isAdmin(current)&&!hasPermission(current,need))throw respond({success:false,error:"Graph access is no longer available"},403);
   if(await installationTenant(env)!==tenant)throw respond({success:false,error:"Installation identity changed"},403);
   const scoped=await devices(env.DB,current,"mikrotik",tenant);
   if(!scoped.some(d=>Number(d.id)===id))throw respond({success:false,error:"Device unavailable or out of scope"},403);
   return {current,scoped};
 };
 const mode=oracleRecordedHistoryMode(env);
 if(mode==="disabled")throw Error("History coverage unavailable");
 const primary=mode==="primary"?await pinOraclePrimaryReader(env,env.DB,tenant,async()=>{await checkScope();}):undefined;
 let minimumThroughId:number;
 if(primary)minimumThroughId=primary.throughIds.network_traffic_samples;
 else{
   const rawEnv=env as typeof env & import("../lib/raw-history-source.server").RawHistorySourceEnv;
   const rawSource=rawEnv.RAW_HISTORY_SOURCE_MODE&&rawEnv.RAW_HISTORY_SOURCE_MODE!=="disabled"
     ?await (await import("../lib/raw-history-source.server")).resolveRawHistorySource(rawEnv):env.DB;
   const latest=await rawSource.prepare("SELECT COALESCE(MAX(id),0) AS through_id FROM network_traffic_samples").first<{through_id:number}>();
   if(!latest)throw Error("History coverage unavailable");
   minimumThroughId=latest.through_id;
 }
 const result=await readOracleTrafficSeries(env,{tenant,routerId:id,interfaceName:port,window,minimumThroughId},primary);
 const {current,scoped}=await checkScope();
 // SQLite performs the same binary UNION ordering/limit as the original query;
 // current link state and archived-only interfaces retain their discovery rules.
 const links=await env.DB.prepare("SELECT interface_name AS name FROM network_router_link_state WHERE router_id=? AND link_type='interface' UNION SELECT CAST(value AS TEXT) AS name FROM json_each(?) ORDER BY name LIMIT 300").bind(id,JSON.stringify(result.interfaces)).all<{name:string}>();
 return {current,devices:scoped,knownPorts:links.results.map(r=>r.name).filter(Boolean),...result};
}

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv & OracleHistoryEnv;
 const session=await getStaffSession(env,request);
 if(!session)return respond({success:false,error:"Authentication required"},401);
 let s:StaffSession=session;
 let allowed=types.filter(t=>canView(s,t));
 if(!allowed.length)return respond({success:false,error:"No network device graph permission"},403);
 const url=new URL(request.url),type=getType(url.searchParams.get("type"))||allowed[0];
 if(!canView(s,type))return respond({success:false,error:"Device category permission required"},403);
 let useOracle=false;
 try{useOracle=type==="mikrotik"&&oracleRecordedHistoryMode(env)!=="disabled";}catch{return respond({success:false,error:"Recorded history is temporarily unavailable"},503);}
 const tenant=useOracle?await installationTenant(env):undefined;
 let allDevices=await devices(env.DB,s,type,tenant);
 const deviceId=validId(url.searchParams.get("device_id"));
 if(deviceId!==null&&!allDevices.some(d=>Number(d.id)===deviceId))return respond({success:false,error:"Device unavailable or out of scope"},404);
 const port=url.searchParams.get("interface")||"";
 if(port.length>128||/[\u0000-\u001f]/.test(port))return respond({success:false,error:"Invalid interface"},400);
 const graphWindow=readWindow(url);
 if(!graphWindow)return respond({success:false,error:"Select a valid time range or a custom Bangladesh-date range of 366 days or less"},400);
 const range=graphWindow.range;
 if(useOracle&&url.searchParams.get("format")==="csv"&&!isAdmin(s)&&!hasPermission(s,"network.graphs.export"))return respond({success:false,error:"Graph export permission required"},403);
 let knownPorts:string[]=[],measured:MeasuredInterface[]=[],data:any[]=[];
 if(deviceId!==null){
  if(useOracle){
   try{
    const result=await oracleSeries(env,request,s,deviceId,port,graphWindow,url.searchParams.get("format")==="csv"?"network.graphs.export":undefined);
    s=result.current;allDevices=result.devices;allowed=types.filter(t=>canView(s,t));
    knownPorts=result.knownPorts;measured=result.measuredInterfaces;data=result.rows;
   }catch(error){return error instanceof Response?error:respond({success:false,error:"Recorded history is temporarily unavailable"},503);}
  }else{
   [knownPorts,measured]=await Promise.all([interfaces(env.DB,type,deviceId),measuredInterfaces(env.DB,type,deviceId)]);
   data=port?await samples(env.DB,type,deviceId,port,graphWindow):[];
  }
 }
 const configured=deviceId===null?[]:(await env.DB.prepare("SELECT g.id,g.device_type,g.device_id,g.interface_name,g.graph_title,g.enabled,g.created_by,g.created_at,CASE WHEN b.graph_id IS NOT NULL THEN 1 ELSE 0 END AS btrc_shared FROM network_graph_definitions g LEFT JOIN network_graph_btrc_shares b ON b.graph_id=g.id WHERE g.device_type=? AND g.device_id=? ORDER BY g.enabled DESC,g.graph_title,g.id").bind(type,deviceId).all<ConfiguredGraph>()).results||[];
 const measuredNames=new Set(measured.map(m=>m.name));
 const ports=[...new Set([...measured.map(m=>m.name),...knownPorts,...configured.map(g=>g.interface_name)])].sort((a,b)=>{
  const activeDiff=Number(measuredNames.has(b))-Number(measuredNames.has(a));
  if(activeDiff)return activeDiff;
  if(a.toLowerCase()==="aggregate")return -1;
  if(b.toLowerCase()==="aggregate")return 1;
  return a.localeCompare(b);
 });
 // Saved favorites are user-owned and must not leak now-inaccessible devices.
 const [folderRows,favoriteRows]=await Promise.all([
  env.DB.prepare("SELECT id,device_type,name FROM network_graph_folders WHERE staff_id=? AND device_type=? ORDER BY name,id").bind(s.staffId,type).all(),
  env.DB.prepare("SELECT id,folder_id,device_type,device_id,interface_name FROM network_graph_favorites WHERE staff_id=? AND device_type=? ORDER BY id").bind(s.staffId,type).all()
 ]);
 const visibleIds=new Set(allDevices.map(d=>Number(d.id)));
 const canExport=isAdmin(s)||hasPermission(s,"network.graphs.export");
 const canManageFolders=isAdmin(s)||hasPermission(s,"network.graphs.folders.manage");
 const canConfigure=isAdmin(s)||hasPermission(s,"network.graphs.configure");
 const canShare=isAdmin(s)||hasPermission(s,"network.graphs.share");
 if(url.searchParams.get("format")==="csv"){
  if(!canExport)return respond({success:false,error:"Graph export permission required"},403);
  if(!deviceId||!port)return respond({success:false,error:"Select a device and interface"},400);
  if(!data.length)return respond({success:false,error:"No measured interface samples"},404);
  const csv=[["Device type","Device","Interface","Series","Avg/Instant RX bps","Avg/Instant TX bps","Sample Count","Observed Peak RX bps","Observed Peak TX bps","Period First Sample (UTC)","Received (UTC)"].map(csvCell).join(","),
   ...data.map((row:any)=>[type,allDevices.find(d=>Number(d.id)===deviceId)?.name||"",port,graphWindow.group,row.rx_bps,row.tx_bps,row.sample_count,row.peak_rx_bps,row.peak_tx_bps,row.source_timestamp,row.received_at].map(csvCell).join(","))].join("\r\n");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(s.staffId,"network.graphs.export","network",type,String(deviceId),JSON.stringify({interface:port,range,from:graphWindow.from,to:graphWindow.to,aggregation:graphWindow.group,rows:data.length})).run();
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-network-graph.csv"',"Cache-Control":"private, no-store"}});
 }
 return respond({success:true,type,allowed,selectedDeviceId:deviceId,selectedInterface:port,devices:allDevices,interfaces:ports,measuredInterfaces:measured,configuredGraphs:configured,samples:data,seriesMode:graphWindow.group,from:graphWindow.from,to:graphWindow.to,canExport,canManageFolders,canConfigure,canShare,
  folders:folderRows.results||[],favorites:(favoriteRows.results||[]).filter((row:any)=>visibleIds.has(Number(row.device_id))),
  collector:type==="switch"?"not_connected":type==="olt"?"requires_verified_olt_samples":"recorded_telemetry",
  note:type==="switch"?"Switch throughput collection is not connected. Showing no invented graph.":type==="olt"?"OLT graphs require real interface/PON RX/TX samples.":"Individual interfaces show a graph only if traffic samples were actually collected."});
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return respond({success:false,error:"Authentication required"},401);
 if(!isSameOrigin(request))return respond({success:false,error:"Cross-origin request blocked"},403);
 if(request.method!=="POST")return respond({success:false,error:"Method not allowed"},405);
 let body:Record<string,unknown>;
 try{const input=await request.json();if(!input||typeof input!=="object"||Array.isArray(input))throw Error();body=input as Record<string,unknown>;}catch{return respond({success:false,error:"JSON object required"},400);}
 const type=getType(body.type),op=body.operation;
 if(op==="set_client_usage_access"){
  // Customer usage is independently session-scoped. This action only enables/disables that own-usage page.
  // Do not attach raw Router/OLT/Switch graph readings to a customer account.
  if(!isAdmin(s)||!hasPermission(s,"network.graphs.share"))return respond({success:false,error:"Admin graph sharing permission required"},403);
  const clientCode=safeName(body.customer_code,80);
  if(!clientCode||typeof body.enabled!=="boolean")return respond({success:false,error:"Valid Customer Code and boolean access required"},400);
  const customer=await env.DB.prepare("SELECT id,name,client_code FROM customers WHERE upper(client_code)=upper(?) LIMIT 1").bind(clientCode).first<{id:number;name:string;client_code:string}>();
  if(!customer)return respond({success:false,error:"Customer Code not found"},404);
  const enabled=body.enabled?1:0;
  await env.DB.batch([
   env.DB.prepare("INSERT INTO customer_usage_graph_access(customer_id,is_enabled,updated_by) VALUES(?,?,?) ON CONFLICT(customer_id) DO UPDATE SET is_enabled=excluded.is_enabled,updated_by=excluded.updated_by,updated_at=datetime('now')").bind(customer.id,enabled,s.staffId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
    .bind(s.staffId,"network.graphs.client_usage_share","network","customer",String(customer.id),JSON.stringify({customer_code:customer.client_code,access_enabled:!!enabled}))
  ]);
  return respond({success:true,client_code:customer.client_code,customer_name:customer.name,enabled:!!enabled,message:"Client's own usage graph access updated. No router-interface data shared."});
 }
 if(!type||!canView(s,type))return respond({success:false,error:"Device category permission required"},403);
 if(op==="share_btrc"){
  if(!isAdmin(s)&&!hasPermission(s,"network.graphs.share"))return respond({success:false,error:"Graph sharing permission required"},403);
  if(type!=="mikrotik")return respond({success:false,error:"BTRC evidence sharing currently supports verified MikroTik interface graphs only"},400);
  const graphId=validId(body.graph_id);
  if(!graphId||typeof body.enabled!=="boolean")return respond({success:false,error:"Graph and enabled flag required"},400);
  const graph=await env.DB.prepare("SELECT id,device_id,interface_name,enabled FROM network_graph_definitions WHERE id=? AND device_type='mikrotik'").bind(graphId).first<{id:number;device_id:number;interface_name:string;enabled:number}>();
  if(!graph)return respond({success:false,error:"Graph not found"},404);
  if(!(await devices(env.DB,s,"mikrotik")).some(d=>Number(d.id)===Number(graph.device_id)))return respond({success:false,error:"Graph outside assigned Branch/POP"},403);
  if(body.enabled&&Number(graph.enabled)!==1)return respond({success:false,error:"Enable the graph before sharing it"},409);
  await env.DB.batch([
   body.enabled
    ?env.DB.prepare("INSERT OR REPLACE INTO network_graph_btrc_shares(graph_id,granted_by,granted_at) VALUES(?,?,datetime('now'))").bind(graphId,s.staffId)
    :env.DB.prepare("DELETE FROM network_graph_btrc_shares WHERE graph_id=?").bind(graphId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
    .bind(s.staffId,"network.graphs.btrc_share","network","network_graph",String(graphId),JSON.stringify({device_id:graph.device_id,interface_name:graph.interface_name,shared:body.enabled}))
  ]);
  return respond({success:true,shared:body.enabled});
 }
 if(op==="create_graphs"){
  if(!isAdmin(s)&&!hasPermission(s,"network.graphs.configure"))return respond({success:false,error:"Graph configuration permission required"},403);
  const deviceId=validId(body.device_id);
  const raw=body.interfaces;
  if(!deviceId||!Array.isArray(raw)||raw.length<1||raw.length>30||raw.some(n=>!safeName(n,128)))return respond({success:false,error:"Choose 1 to 30 valid discovered interfaces"},400);
  const selected=[...new Set(raw.map(n=>String(n).trim()))];
  if(selected.length!==raw.length)return respond({success:false,error:"Duplicate interfaces are not allowed"},400);
  const scoped=await devices(env.DB,s,type);
  let device=scoped.find(d=>Number(d.id)===deviceId);
  if(!device)return respond({success:false,error:"Device not accessible in your Branch/POP"},403);
  let discovered:string[],measured:MeasuredInterface[];
  try{
   if(type==="mikrotik"&&oracleRecordedHistoryMode(env as AuthEnv & OracleHistoryEnv)!=="disabled"){
    const result=await oracleSeries(env as AuthEnv & OracleHistoryEnv,request,s,deviceId,"",{range:"day",group:"raw"},"network.graphs.configure");
    device=result.devices.find(d=>Number(d.id)===deviceId)!;
    discovered=result.knownPorts;measured=result.measuredInterfaces;
   }else{discovered=await interfaces(env.DB,type,deviceId);measured=await measuredInterfaces(env.DB,type,deviceId);}
  }catch(error){return error instanceof Response?error:respond({success:false,error:"Recorded history is temporarily unavailable"},503);}
  const verified=new Set(discovered);
  for(const sample of measured)verified.add(sample.name);
  if(selected.some(name=>!verified.has(name)))return respond({success:false,error:"Interface not discovered on this device. Refresh discovery; graph not created."},400);
  const statements=selected.map(name=>env.DB.prepare(
   "INSERT INTO network_graph_definitions(device_type,device_id,interface_name,graph_title,created_by) VALUES(?,?,?,?,?) "+
   "ON CONFLICT(device_type,device_id,interface_name) DO UPDATE SET enabled=1,updated_at=datetime('now')"
  ).bind(type,deviceId,name,(device.name+" / "+name).slice(0,200),s.staffId));
  statements.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
   .bind(s.staffId,"network.graphs.configure","network",type,String(deviceId),JSON.stringify({device_name:device.name,interfaces:selected,action:"create_or_enable"})));
  await env.DB.batch(statements);
  return respond({success:true,created:selected.length,message:"Selected interface graph configurations saved. Throughput requires matching real collector samples."});
 }
 if(op==="disable_graph"){
  if(!isAdmin(s)&&!hasPermission(s,"network.graphs.configure"))return respond({success:false,error:"Graph configuration permission required"},403);
  const graphId=validId(body.graph_id);
  if(!graphId)return respond({success:false,error:"Graph ID required"},400);
  const graph=await env.DB.prepare("SELECT id,device_id,interface_name FROM network_graph_definitions WHERE id=? AND device_type=?").bind(graphId,type).first<{id:number;device_id:number;interface_name:string}>();
  if(!graph)return respond({success:false,error:"Graph not found"},404);
  if(!(await devices(env.DB,s,type)).some(d=>Number(d.id)===graph.device_id))return respond({success:false,error:"Graph device outside your Branch/POP"},403);
  await env.DB.batch([
   env.DB.prepare("UPDATE network_graph_definitions SET enabled=0,updated_at=datetime('now') WHERE id=? AND device_type=?").bind(graphId,type),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
    .bind(s.staffId,"network.graphs.disable","network",type,String(graph.device_id),JSON.stringify({graph_id:graphId,interface_name:graph.interface_name}))
  ]);
  return respond({success:true});
 }
 if(!isAdmin(s)&&!hasPermission(s,"network.graphs.folders.manage"))return respond({success:false,error:"Graph folder management permission required"},403);
 if(op==="create_folder"){
  const name=safeName(body.name);if(!name)return respond({success:false,error:"Folder name required (1-80 characters)"},400);
  const r=await env.DB.prepare("INSERT OR IGNORE INTO network_graph_folders(staff_id,device_type,name) VALUES(?,?,?)").bind(s.staffId,type,name).run();
  return respond({success:!!r.meta.changes,error:r.meta.changes?undefined:"Folder already exists"},r.meta.changes?200:409);
 }
 const folderId=validId(body.folder_id);
 if(!folderId)return respond({success:false,error:"Folder ID required"},400);
 const folder=await env.DB.prepare("SELECT id FROM network_graph_folders WHERE id=? AND staff_id=? AND device_type=?").bind(folderId,s.staffId,type).first();
 if(!folder)return respond({success:false,error:"Folder not found or inaccessible"},404);
 if(op==="rename_folder"){
  const name=safeName(body.name);if(!name)return respond({success:false,error:"Valid folder name required"},400);
  const result=await env.DB.prepare("UPDATE OR IGNORE network_graph_folders SET name=?,updated_at=datetime('now') WHERE id=? AND staff_id=?").bind(name,folderId,s.staffId).run();
  return respond({success:!!result.meta.changes,error:result.meta.changes?undefined:"Name already exists"},result.meta.changes?200:409);
 }
 if(op==="delete_folder"){
  await env.DB.prepare("DELETE FROM network_graph_folders WHERE id=? AND staff_id=?").bind(folderId,s.staffId).run();
  return respond({success:true});
 }
 if(op==="unpin"){
  const favoriteId=validId(body.favorite_id);
  if(!favoriteId)return respond({success:false,error:"Invalid favorite"},400);
  await env.DB.prepare("DELETE FROM network_graph_favorites WHERE id=? AND folder_id=? AND staff_id=? AND device_type=?").bind(favoriteId,folderId,s.staffId,type).run();
  return respond({success:true});
 }
 if(op==="pin"){
  const deviceId=validId(body.device_id),port=safeName(body.interface_name,128);
  if(!deviceId||!port)return respond({success:false,error:"Device and interface required"},400);
  if(!(await devices(env.DB,s,type)).some(x=>Number(x.id)===deviceId))return respond({success:false,error:"Device is not accessible"},403);
  // Only configured, enabled graphs can be saved into the user\u0027s folders.
  // No manually typed phantom port may create a graph favorite.
  const graph=await env.DB.prepare("SELECT id FROM network_graph_definitions WHERE device_type=? AND device_id=? AND interface_name=? AND enabled=1").bind(type,deviceId,port).first();
  if(!graph)return respond({success:false,error:"Create and enable this interface graph before adding it to a folder"},409);
  const result=await env.DB.prepare("INSERT OR IGNORE INTO network_graph_favorites(folder_id,staff_id,device_type,device_id,interface_name) VALUES(?,?,?,?,?)").bind(folderId,s.staffId,type,deviceId,port).run();
  return respond({success:!!result.meta.changes,error:result.meta.changes?undefined:"Already in folder"},result.meta.changes?200:409);
 }
 return respond({success:false,error:"Unknown folder operation"},400);
}
