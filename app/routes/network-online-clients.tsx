import type { LoaderFunctionArgs } from "react-router";
import { Form, Link, redirect, useLoaderData, useRevalidator } from "react-router";
import { useContext } from "react";
import { translateText } from "../locales";
import { UiLanguageContext } from "../lib/ui-language-context";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

type Option={id:number;name:string;parent_id?:number|null};
type Client={
 id:number;name:string;phone:string|null;client_code:string|null;username:string|null;
 server_name:string|null;protocol_type:string|null;connection_type:string|null;
 mikrotik_profile:string|null;zone_name:string|null;sub_zone_name:string|null;
 box_name:string|null;package_name:string|null;live_status:string;allocated_ip:string|null;
 last_checked_at:string|null;online_since:string|null;offline_since:string|null;olt_name?:string|null;
};
const live="CASE WHEN ccs.last_checked_at IS NOT NULL AND datetime(ccs.last_checked_at)>=datetime('now','-5 minutes') THEN coalesce(ccs.connection_status,'unknown') ELSE 'unknown' END";
const cleanId=(v:string)=>/^[1-9]\d{0,9}$/.test(v)&&Number.isSafeInteger(Number(v));

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv, db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session)throw redirect("/login");
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!admin&&!hasPermission(session,"customers.view")&&!hasPermission(session,"customers.list"))
   throw new Response("Customer monitoring view permission required",{status:403});
 const canOlt=admin||hasPermission(session,"network.olt.view");
 const url=new URL(request.url);
 const val=(key:string,max=100)=>String(url.searchParams.get(key)||"").trim().slice(0,max);
 const f={q:val("q",80),server:val("server"),protocol:val("protocol"),status:val("status",12),
          zone:val("zone",12),sub_zone:val("sub_zone",12),box:val("box",12),
          connection_type:val("connection_type"),olt:val("olt",12)};
 if(!["","online","offline","unknown"].includes(f.status))f.status="";
 const pageRaw=Number(val("page",8)||"1"),page=Number.isSafeInteger(pageRaw)?Math.max(1,Math.min(100000,pageRaw)):1;
 const [oltsR,zonesR,subZonesR,boxesR,serversR,protocolsR,typesR]=await Promise.all([
  canOlt?db.prepare("SELECT d.id,d.name FROM network_devices d WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) ORDER BY d.name LIMIT 300").bind(admin?1:0,session.staffId).all<Option>():Promise.resolve({results:[] as Option[]}),
  db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all<Option>(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all<Option>(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all<Option>(),
  db.prepare("SELECT DISTINCT server_name AS value FROM customers WHERE archived_at IS NULL AND trim(coalesce(server_name,''))<>'' ORDER BY value LIMIT 200").all<{value:string}>(),
  db.prepare("SELECT DISTINCT protocol_type AS value FROM customers WHERE archived_at IS NULL AND trim(coalesce(protocol_type,''))<>'' ORDER BY value LIMIT 50").all<{value:string}>(),
  db.prepare("SELECT DISTINCT connection_type AS value FROM customers WHERE archived_at IS NULL AND trim(coalesce(connection_type,''))<>'' ORDER BY value LIMIT 100").all<{value:string}>()
 ]);
 const olts=oltsR.results||[];
 if(f.olt&&(!canOlt||!cleanId(f.olt)||!olts.some(o=>o.id===Number(f.olt))))
   throw new Response("OLT not accessible",{status:403});
 for(const k of ["zone","sub_zone","box"] as const)if(f[k]&&!cleanId(f[k]))throw new Response("Invalid location filter",{status:400});
 const conditions=["c.archived_at IS NULL"],args:(string|number)[]=[];
 for(const [key,col] of [["server","c.server_name"],["protocol","c.protocol_type"],["connection_type","c.connection_type"],["zone","z.id"],["sub_zone","sz.id"],["box","b.id"]] as const){
  if(!f[key])continue;
  conditions.push(col+"=?");
  args.push(["zone","sub_zone","box"].includes(key)?Number(f[key]):f[key]);
 }
 if(f.olt){conditions.push("EXISTS(SELECT 1 FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id WHERE pc.customer_id=c.id AND p.device_id=?)");args.push(Number(f.olt));}
 if(f.q){const term="%"+f.q+"%";conditions.push("(c.name LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR c.phone LIKE ?)");args.push(term,term,term,term);}
 const from=" FROM customers c LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'";
 const where=" WHERE "+conditions.join(" AND ");
 const summary=await db.prepare("SELECT COUNT(*) AS total,SUM(CASE WHEN "+live+"='online' THEN 1 ELSE 0 END) AS online,SUM(CASE WHEN "+live+"='offline' THEN 1 ELSE 0 END) AS offline,SUM(CASE WHEN "+live+"='unknown' THEN 1 ELSE 0 END) AS unknown"+from+where).bind(...args).first<{total:number;online:number;offline:number;unknown:number}>();
 const stats={total:Number(summary?.total||0),online:Number(summary?.online||0),offline:Number(summary?.offline||0),unknown:Number(summary?.unknown||0)};
 const matching=f.status?stats[f.status as "online"|"offline"|"unknown"]:stats.total;
 const totalPages=Math.max(1,Math.ceil(matching/100)),currentPage=Math.min(page,totalPages);
 // Only admins can receive subscriber IP allocations. Never expose an IP in staff loader JSON without scope enforcement.
 const ipSelection="CASE WHEN ?=1 THEN COALESCE((SELECT d.ip_address FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='' ORDER BY d.updated_at DESC,d.id DESC LIMIT 1),(SELECT a.ip_address FROM ip_address_allocations a WHERE a.customer_id=c.id AND a.status='allocated' ORDER BY a.id DESC LIMIT 1),'') ELSE NULL END AS allocated_ip,";
 const result=await db.prepare("SELECT c.id,c.name,c.phone,c.client_code,c.username,c.server_name,c.protocol_type,c.connection_type,c.mikrotik_profile,pkg.name AS package_name,b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name,"+ipSelection+live+" AS live_status,ccs.last_checked_at,ccs.online_since,ccs.offline_since"+from+" LEFT JOIN packages pkg ON pkg.id=c.package_id"+where+(f.status?" AND "+live+"=?":"")+" ORDER BY c.id DESC LIMIT 100 OFFSET ?").bind(admin?1:0,...args,...(f.status?[f.status]:[]),(currentPage-1)*100).all<Client>();
 const clients=result.results||[];
 if(canOlt&&clients.length&&olts.length){
  const ids=clients.map(c=>c.id),allowed=olts.map(o=>o.id);
  const mapped=await db.prepare("SELECT pc.customer_id,MIN(p.device_id) AS device_id FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id WHERE pc.customer_id IN ("+ids.map(()=>"?").join(",")+") AND p.device_id IN ("+allowed.map(()=>"?").join(",")+") "+(f.olt?" AND p.device_id=? ":"")+"GROUP BY pc.customer_id").bind(...ids,...allowed,...(f.olt?[Number(f.olt)]:[])).all<{customer_id:number;device_id:number}>();
  const lookup=new Map((mapped.results||[]).map(o=>[o.customer_id,olts.find(d=>d.id===o.device_id)?.name||"—"]));
  for(const c of clients)c.olt_name=lookup.get(c.id)||null;
 }
 return {clients,stats,options:{olts,zones:zonesR.results||[],subZones:subZonesR.results||[],boxes:boxesR.results||[],servers:(serversR.results||[]).map(o=>o.value),protocols:(protocolsR.results||[]).map(o=>o.value),types:(typesR.results||[]).map(o=>o.value)},
         f,matching,currentPage,totalPages,canOlt,canViewAllocatedIp:admin};
}
const card:React.CSSProperties={padding:16,background:"#fff",border:"1px solid #deebf1",borderRadius:12};
const input:React.CSSProperties={padding:"9px 10px",width:"100%",minWidth:0,border:"1px solid #cfdce6",borderRadius:8,background:"#fff",fontSize:12};
const label:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"#607387"};
const button:React.CSSProperties={padding:"9px 13px",borderRadius:8,border:0,background:"#123d5b",color:"#fff",fontSize:12,fontWeight:700,cursor:"pointer"};
function bd(v:string|null){
 if(!v)return "—";
 const n=v.replace(" ","T"),d=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(n)?n:n+"Z");
 return Number.isFinite(d.getTime())?d.toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hour12:false}):"—";
}
function duration(v:string|null,status:string){
 if(!v||status==="unknown")return "—";
 const d=new Date(v.replace(" ","T")+"Z");
 if(!Number.isFinite(d.getTime()))return "—";
 const s=Math.max(0,Math.floor((Date.now()-d.getTime())/1000)),days=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);
 const hh=String(h).padStart(2,"0"),mm=String(m).padStart(2,"0"),ss=String(s%60).padStart(2,"0");
 return days>0?days+"d "+hh+":"+mm+":"+ss:"0d."+hh+":"+mm+":"+ss;
}
function statusColor(status:string):React.CSSProperties{
 return {display:"inline-block",fontSize:11,fontWeight:700,borderRadius:5,padding:"5px 8px",
  color:status==="online"?"#086645":status==="offline"?"#a12439":"#64748b",
  background:status==="online"?"#defaea":status==="offline"?"#ffe5e7":"#edf1f5"};
}
export default function OnlineClientMonitoring(){
 const language=useContext(UiLanguageContext);
 const tr=(text:string)=>translateText(text,language);
 const {clients,stats,options,f,matching,currentPage,totalPages,canOlt,canViewAllocatedIp}=useLoaderData<typeof loader>();
 const revalidator=useRevalidator();
 const pageLink=(page:number,status=f.status)=>{const p=new URLSearchParams();
   for(const [k,v] of Object.entries(f))if(v&&k!=="status")p.set(k,v);
   if(status)p.set("status",status);p.set("page",String(page));return "/network/online-clients?"+p.toString();};
 const select=(name:string,values:{value:string;label:string}[],all:string,translateValues=false)=><select name={name} style={input} defaultValue={String(f[name as keyof typeof f]||"")} key={name+":"+f[name as keyof typeof f]}>
   <option value="">{tr(all)}</option>{values.map(v=><option key={v.value} value={v.value}>{translateValues?tr(v.label):v.label}</option>)}
 </select>;
 const nameOpt=(items:Option[])=>items.map(i=>({value:String(i.id),label:i.name}));
 const stringOpt=(items:string[])=>items.map(i=>({value:i,label:i}));
 return <div style={{maxWidth:1300,margin:"0 auto",display:"grid",gap:14}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
   <div><div style={{fontSize:12,color:"#6c7b8c"}}>{tr("Network / Client Monitoring")}</div><h1 style={{fontSize:25,color:"#18364d",margin:"5px 0"}}>{tr("Online Clients Monitoring")}</h1><p style={{margin:0,fontSize:12,color:"#657588"}}>{tr("MikroTik PPPoE monitoring · ERP data")}</p></div>
   <div style={{display:"flex",gap:8}}>{canOlt&&<Link to="/network/olt-dashboard" style={{...button,background:"#0d7f75"}}>{tr("OLT Dashboard")}</Link>}<button style={button} onClick={()=>revalidator.revalidate()} disabled={revalidator.state!=="idle"} type="button">{revalidator.state==="idle"?tr("↻ Refresh"):tr("Refreshing…")}</button></div>
  </header>
  <div style={{background:"#eef7fd",border:"1px solid #c9dff1",borderRadius:9,padding:12,color:"#24516d",fontSize:12}}>{tr("Counts use verified ERP client checks from the last 5 minutes. The separate portal.jupiterbd.net monitoring database is not connected. Stale status is shown as Unknown, not Offline.")}</div>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10}}>
   {([["Total Users",stats.total,"#0988b8"],["Online Users",stats.online,"#0c9a94"],["Offline Users",stats.offline,"#50616c"],["Unknown / Stale",stats.unknown,"#b58219"]] as const).map(([name,value,color])=><div key={name} style={{...card,border:0,background:color,color:"#fff"}}><div style={{fontSize:12,fontWeight:700}}>{tr(name)}</div><strong style={{fontSize:28}}>{Number(value).toLocaleString("en-BD")}</strong></div>)}
  </div>
  <section style={card}>
   <Form method="get" style={{display:"grid",gap:12}}>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}>
     <label style={label}>{tr("SERVER")}{select("server",stringOpt(options.servers),"All Servers")}</label>
     <label style={label}>{tr("PROTOCOL")}{select("protocol",stringOpt(options.protocols),"All Protocols")}</label>
     <label style={label}>{tr("STATUS")}{select("status",stringOpt(["online","offline","unknown"]),"All Statuses",true)}</label>
     <label style={label}>{tr("ZONE")}{select("zone",nameOpt(options.zones),"All Zones")}</label>
     <label style={label}>{tr("SUB ZONE")}{select("sub_zone",nameOpt(options.subZones),"All Sub Zones")}</label>
     <label style={label}>{tr("BOX")}{select("box",nameOpt(options.boxes),"All Boxes")}</label>
     <label style={label}>{tr("CONNECTION TYPE")}{select("connection_type",stringOpt(options.types),"All Connection Types")}</label>
     {canOlt&&<label style={label}>{tr("OLT")}{select("olt",nameOpt(options.olts),"All OLTs")}</label>}
     <label style={label}>{tr("CLIENT / PPPoE")}<input name="q" style={input} maxLength={80} defaultValue={f.q} placeholder={tr("Code / PPPoE / name / phone")}/></label>
    </div>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
     <small style={{color:"#748295"}}>{tr("Showing {shown} of {total} clients").replace("{shown}",clients.length.toLocaleString("en-BD")).replace("{total}",matching.toLocaleString("en-BD"))}</small>
     <div style={{display:"flex",gap:8}}><Link to="/network/online-clients" style={{...button,background:"#edf2f5",color:"#23435b"}}>{tr("Reset")}</Link><button type="submit" style={button}>{tr("Apply Filters")}</button></div>
    </div>
   </Form>
  </section>
  <section style={{...card,padding:0,overflow:"hidden"}}>
   <div style={{overflowX:"auto"}}><table style={{borderCollapse:"collapse",fontSize:12,minWidth:1020,width:"100%"}}>
    <thead><tr style={{background:"#23445b",color:"#fff",textAlign:"left"}}>{["Code / PPPoE","Client",...(canViewAllocatedIp?["Allocated IP"]:[]),"Zone / Sub Zone / Box","Server / Protocol","Profile / Package","Connection Type","Status","OLT Mapping","Duration","Last Checked"].map(t=><th key={t} style={{padding:"11px 9px",whiteSpace:"nowrap"}}>{tr(t)}</th>)}</tr></thead>
    <tbody>{clients.map(c=><tr key={c.id} style={{borderBottom:"1px solid #e5edf3"}}>
     <td style={{padding:9}}><strong>{c.client_code||"—"}</strong><div>{c.username||"—"}</div></td>
     <td style={{padding:9}}><Link to={"/customers/"+c.id} style={{color:"#116597",fontWeight:700}}>{c.name}</Link><div style={{color:"#68798a"}}>{c.phone||"—"}</div></td>
     {canViewAllocatedIp&&<td style={{padding:9,whiteSpace:"nowrap"}} title="Saved allocation, not a verified live PPPoE or destination IP">{c.allocated_ip||"—"}</td>}
     <td style={{padding:9}}>{c.zone_name||"—"}<div style={{color:"#68798a"}}>{[c.sub_zone_name,c.box_name].filter(Boolean).join(" / ")||"—"}</div></td>
     <td style={{padding:9}}>{c.server_name||"—"}<div style={{color:"#68798a"}}>{c.protocol_type||"—"}</div></td>
     <td style={{padding:9}}>{c.mikrotik_profile||c.package_name||"—"}</td>
     <td style={{padding:9}}>{c.connection_type||"—"}</td>
     <td style={{padding:9}}><span style={statusColor(c.live_status)}>{tr(c.live_status==="online"?"Connected":c.live_status==="offline"?"Offline":"Unknown")}</span></td>
     <td style={{padding:9}}>{canOlt?(c.olt_name?c.olt_name:tr("Unmapped")):"—"}</td>
     <td style={{padding:9,whiteSpace:"nowrap"}}>{duration(c.live_status==="online"?c.online_since:c.offline_since,c.live_status)}</td>
     <td style={{padding:9,whiteSpace:"nowrap"}}>{bd(c.last_checked_at)}</td>
    </tr>)}
    {!clients.length&&<tr><td colSpan={canViewAllocatedIp?11:10} style={{padding:22,textAlign:"center",color:"#6b7789"}}>{tr("No matching clients.")}</td></tr>}
    </tbody></table></div>
   <div style={{padding:12,display:"flex",justifyContent:"space-between",alignItems:"center",gap:9,fontSize:12}}>
    <span>{tr("Page {current} / {total}").replace("{current}",String(currentPage)).replace("{total}",String(totalPages))}</span><div style={{display:"flex",gap:7}}>{currentPage>1&&<Link style={button} to={pageLink(currentPage-1)}>{tr("Previous")}</Link>}{currentPage<totalPages&&<Link style={button} to={pageLink(currentPage+1)}>{tr("Next")}</Link>}</div>
   </div>
  </section>
  {canViewAllocatedIp&&<p style={{fontSize:11,color:"#708297",margin:0}}>Allocated IP is the saved customer device or IP allocation, not verified live PPPoE IP. Remote/destination IP and port are unavailable until authenticated connection-flow telemetry is integrated; no inferred IP data is shown.</p>}
  <p style={{fontSize:11,color:"#708297",margin:0}}>{tr("Read-only view. PPPoE status is not optical LOS, RX or TX verification. No router configuration, billing, or scheduler changes are made.")}</p>
 </div>;
}
