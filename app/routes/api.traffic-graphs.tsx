import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "../lib/auth.server";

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

async function devices(db:D1Database,s:StaffSession,type:DeviceType){
 const admin=isAdmin(s)?1:0;
 if(type==="mikrotik"){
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
async function samples(db:D1Database,type:DeviceType,id:number,port:string,range:string){
 // Lifetime spans all still-retained measurements, never a rolling one-year window.
 // Downsample on the server so long histories do not send millions of points to the browser.
 if(range==="lifetime"&&type!=="switch"){
  const table=type==="mikrotik"?"network_traffic_samples":"olt_connector_samples";
  const condition=type==="mikrotik"
   ?"router_id=? AND interface_name=?"
   :"device_id=? AND item_key=? AND sample_type IN ('pon','interface') AND rx_bps IS NOT NULL AND tx_bps IS NOT NULL";
  const bounds=await db.prepare(`SELECT MIN(julianday(source_timestamp)) AS first_day, MAX(julianday(source_timestamp)) AS last_day FROM ${table} WHERE ${condition}`).bind(id,port).first<{first_day:number|null;last_day:number|null}>();
  if(bounds?.first_day==null||bounds.last_day==null)return [];
  const spanDays=Math.max(0,bounds.last_day-bounds.first_day);
  // Bangladesh-local calendar buckets. Plotted values are averages of genuine recorded readings.
  const bucket=spanDays<=1?"%Y-%m-%d %H:%M":spanDays<=45?"%Y-%m-%d %H":spanDays<=730?"%Y-%m-%d":"%Y-%m";
  const result=await db.prepare(
   `SELECT MIN(id) AS id, AVG(rx_bps) AS rx_bps, AVG(tx_bps) AS tx_bps, MIN(source_timestamp) AS source_timestamp, MAX(source_timestamp) AS last_source_timestamp, COUNT(*) AS sample_count, MAX(received_at) AS received_at `+
   `FROM ${table} WHERE ${condition} GROUP BY strftime(?,source_timestamp,'+6 hours') `+
   "ORDER BY MIN(julianday(source_timestamp)), MIN(id) LIMIT 2000"
  ).bind(id,port,bucket).all();
  return result.results;
 }
 const period=range==="hour"?"-1 hours":range==="six"?"-6 hours":"-24 hours";
 if(type==="mikrotik"){
  const result=await db.prepare("SELECT id,rx_bps,tx_bps,source_timestamp,received_at FROM network_traffic_samples WHERE router_id=? AND interface_name=? AND julianday(source_timestamp)>=julianday('now',?) ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 3000").bind(id,port,period).all();
  return result.results.reverse();
 }
 if(type==="olt"){
  const result=await db.prepare("SELECT id,rx_bps,tx_bps,source_timestamp,received_at FROM olt_connector_samples WHERE device_id=? AND item_key=? AND sample_type IN ('pon','interface') AND rx_bps IS NOT NULL AND tx_bps IS NOT NULL AND julianday(source_timestamp)>=julianday('now',?) ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 3000").bind(id,port,period).all();
  return result.results.reverse();
 }
 // No switch throughput collector exists in this ERP. Never fabricate RX/TX.
 return [];
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const s=await getStaffSession(env,request);
 if(!s)return respond({success:false,error:"Authentication required"},401);
 const allowed=types.filter(t=>canView(s,t));
 if(!allowed.length)return respond({success:false,error:"No network device graph permission"},403);
 const url=new URL(request.url),type=getType(url.searchParams.get("type"))||allowed[0];
 if(!canView(s,type))return respond({success:false,error:"Device category permission required"},403);
 const allDevices=await devices(env.DB,s,type);
 const deviceId=validId(url.searchParams.get("device_id"));
 if(deviceId!==null&&!allDevices.some(d=>Number(d.id)===deviceId))return respond({success:false,error:"Device unavailable or out of scope"},404);
 const [knownPorts,measured,configured]=deviceId===null?[[],[],[]] as [string[],MeasuredInterface[],ConfiguredGraph[]]:await Promise.all([
  interfaces(env.DB,type,deviceId),measuredInterfaces(env.DB,type,deviceId),
  env.DB.prepare("SELECT g.id,g.device_type,g.device_id,g.interface_name,g.graph_title,g.enabled,g.created_by,g.created_at,CASE WHEN b.graph_id IS NOT NULL THEN 1 ELSE 0 END AS btrc_shared FROM network_graph_definitions g LEFT JOIN network_graph_btrc_shares b ON b.graph_id=g.id WHERE g.device_type=? AND g.device_id=? ORDER BY g.enabled DESC,g.graph_title,g.id").bind(type,deviceId).all<ConfiguredGraph>().then(r=>r.results||[])
 ]);
 const measuredNames=new Set(measured.map(m=>m.name));
 const ports=[...new Set([...measured.map(m=>m.name),...knownPorts,...configured.map(g=>g.interface_name)])].sort((a,b)=>{
  const activeDiff=Number(measuredNames.has(b))-Number(measuredNames.has(a));
  if(activeDiff)return activeDiff;
  if(a.toLowerCase()==="aggregate")return -1;
  if(b.toLowerCase()==="aggregate")return 1;
  return a.localeCompare(b);
 });
 const port=url.searchParams.get("interface")||"";
 if(port.length>128)return respond({success:false,error:"Invalid interface"},400);
 const range=url.searchParams.get("range")||"hour";
 if(!["hour","six","day","lifetime"].includes(range))return respond({success:false,error:"Invalid time range"},400);
 // Saved favorites are user-owned and must not leak now-inaccessible devices.
 const [folderRows,favoriteRows]=await Promise.all([
  env.DB.prepare("SELECT id,device_type,name FROM network_graph_folders WHERE staff_id=? AND device_type=? ORDER BY name,id").bind(s.staffId,type).all(),
  env.DB.prepare("SELECT id,folder_id,device_type,device_id,interface_name FROM network_graph_favorites WHERE staff_id=? AND device_type=? ORDER BY id").bind(s.staffId,type).all()
 ]);
 const visibleIds=new Set(allDevices.map(d=>Number(d.id)));
 const data=deviceId!==null&&port?await samples(env.DB,type,deviceId,port,range):[];
 const canExport=isAdmin(s)||hasPermission(s,"network.graphs.export");
 const canManageFolders=isAdmin(s)||hasPermission(s,"network.graphs.folders.manage");
 const canConfigure=isAdmin(s)||hasPermission(s,"network.graphs.configure");
 const canShare=isAdmin(s)||hasPermission(s,"network.graphs.share");
 if(url.searchParams.get("format")==="csv"){
  if(!canExport)return respond({success:false,error:"Graph export permission required"},403);
  if(!deviceId||!port)return respond({success:false,error:"Select a device and interface"},400);
  if(!data.length)return respond({success:false,error:"No measured interface samples"},404);
  const csv=[["Device type","Device","Interface",range==="lifetime"?"Average RX bps":"RX bps",range==="lifetime"?"Average TX bps":"TX bps",range==="lifetime"?"First sample at (UTC)":"Sampled at (UTC)","Received at (UTC)"].map(csvCell).join(","),
   ...data.map((row:any)=>[type,allDevices.find(d=>Number(d.id)===deviceId)?.name||"",port,row.rx_bps,row.tx_bps,row.source_timestamp,row.received_at].map(csvCell).join(","))].join("\r\n");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(s.staffId,"network.graphs.export","network",type,String(deviceId),JSON.stringify({interface:port,range,rows:data.length})).run();
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-network-graph.csv"',"Cache-Control":"private, no-store"}});
 }
 return respond({success:true,type,allowed,selectedDeviceId:deviceId,selectedInterface:port,devices:allDevices,interfaces:ports,measuredInterfaces:measured,configuredGraphs:configured,samples:data,canExport,canManageFolders,canConfigure,canShare,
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
 try{const input=await request.json();if(!input||typeof input!=="object"||Array.isArray(input))throw Error();body=input;}catch{return respond({success:false,error:"JSON object required"},400);}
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
  const device=scoped.find(d=>Number(d.id)===deviceId);
  if(!device)return respond({success:false,error:"Device not accessible in your Branch/POP"},403);
  const verified=new Set(await interfaces(env.DB,type,deviceId));
  const measured=await measuredInterfaces(env.DB,type,deviceId);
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
