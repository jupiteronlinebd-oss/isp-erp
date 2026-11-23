import type { LoaderFunctionArgs } from "react-router";
import { Form, Link, redirect, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { useContext, useEffect } from "react";
import { translateText } from "../locales";
import { UiLanguageContext } from "../lib/ui-language-context";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { loadClientNetworkObservations, type ClientNetworkObservation } from "../lib/online-client-monitoring.server";

type Option={id:number;name:string;parent_id?:number|null};
type Client={
 id:number;name:string;phone:string|null;client_code:string|null;username:string|null;
 server_name:string|null;protocol_type:string|null;connection_type:string|null;
 mikrotik_profile:string|null;zone_name:string|null;sub_zone_name:string|null;
 box_name:string|null;package_name:string|null;live_status:string;
 last_checked_at:string|null;online_since:string|null;offline_since:string|null;olt_name?:string|null;
 network?:ClientNetworkObservation;
};
const live="CASE WHEN julianday(ccs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now') AND ccs.connection_status IN ('online','offline') THEN ccs.connection_status ELSE 'unknown' END";
const cleanId=(v:string)=>/^[1-9]\d{0,9}$/.test(v)&&Number.isSafeInteger(Number(v));

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv, db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session)throw redirect("/login");
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!admin&&!hasPermission(session,"customers.view")&&!hasPermission(session,"customers.list"))
   throw new Response("Customer monitoring view permission required",{status:403});
 const canOlt=admin||hasPermission(session,"network.olt.view");
 const canAccounting=admin||hasPermission(session,"btrc.accounting.view");
 const scope=admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,scopeArgs=admin?[]:[session.staffId];
 const customerFrom=" FROM customers c LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'";
 const visibleCustomers=" WHERE c.archived_at IS NULL"+scope;
 const url=new URL(request.url);
 const val=(key:string,max=100)=>String(url.searchParams.get(key)||"").trim().slice(0,max);
 const f={q:val("q",80),server:val("server"),protocol:val("protocol"),status:val("status",12),
          zone:val("zone",12),sub_zone:val("sub_zone",12),box:val("box",12),
          connection_type:val("connection_type"),olt:val("olt",12)};
 if(!["","online","offline","unknown"].includes(f.status))f.status="";
 const pageRaw=Number(val("page",8)||"1"),page=Number.isSafeInteger(pageRaw)?Math.max(1,Math.min(100000,pageRaw)):1;
 const [oltsR,zonesR,subZonesR,boxesR,serversR,protocolsR,typesR]=await Promise.all([
  canOlt?db.prepare("SELECT d.id,d.name FROM network_devices d WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) ORDER BY d.name LIMIT 300").bind(admin?1:0,session.staffId).all<Option>():Promise.resolve({results:[] as Option[]}),
  db.prepare("SELECT DISTINCT z.id,z.name"+customerFrom+visibleCustomers+" AND z.status='active' ORDER BY z.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT sz.id,sz.name,sz.parent_id"+customerFrom+visibleCustomers+" AND sz.status='active' ORDER BY sz.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT b.id,b.name,b.parent_id"+customerFrom+visibleCustomers+" AND b.status='active' ORDER BY b.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT c.server_name AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.server_name,''))<>'' ORDER BY value LIMIT 200").bind(...scopeArgs).all<{value:string}>(),
  db.prepare("SELECT DISTINCT c.protocol_type AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.protocol_type,''))<>'' ORDER BY value LIMIT 50").bind(...scopeArgs).all<{value:string}>(),
  db.prepare("SELECT DISTINCT c.connection_type AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.connection_type,''))<>'' ORDER BY value LIMIT 100").bind(...scopeArgs).all<{value:string}>()
 ]);
 const olts=oltsR.results||[];
 if(f.olt&&(!canOlt||!cleanId(f.olt)||!olts.some(o=>o.id===Number(f.olt))))
   throw new Response("OLT not accessible",{status:403});
 for(const k of ["zone","sub_zone","box"] as const)if(f[k]&&!cleanId(f[k]))throw new Response("Invalid location filter",{status:400});
 const conditions=["c.archived_at IS NULL",...(admin?[]:[STAFF_CUSTOMER_SCOPE_SQL])],args:(string|number)[]=[...scopeArgs];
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
 const result=await db.prepare("SELECT c.id,c.name,c.phone,c.client_code,c.username,c.server_name,c.protocol_type,c.connection_type,c.mikrotik_profile,pkg.name AS package_name,b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name,"+live+" AS live_status,ccs.last_checked_at,ccs.online_since,ccs.offline_since"+from+" LEFT JOIN packages pkg ON pkg.id=c.package_id"+where+(f.status?" AND "+live+"=?":"")+" ORDER BY c.id DESC LIMIT 100 OFFSET ?").bind(...args,...(f.status?[f.status]:[]),(currentPage-1)*100).all<Client>();
 const clients=result.results||[];
 const network=await loadClientNetworkObservations(db,clients.map(c=>c.id),{staffId:session.staffId,allBranches:admin},admin);
 for(const client of clients)client.network=network.observations.get(client.id);
 if(canOlt&&clients.length&&olts.length){
  const ids=clients.map(c=>c.id),lookup=new Map<number,string>();
  for(let offset=0;offset<ids.length;offset+=90){
   const batch=ids.slice(offset,offset+90);
   const mapped=await db.prepare("SELECT pc.customer_id,MIN(p.device_id) AS device_id FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id JOIN network_devices d ON d.id=p.device_id WHERE pc.customer_id IN ("+batch.map(()=>"?").join(",")+") AND (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) "+(f.olt?" AND p.device_id=? ":"")+"GROUP BY pc.customer_id").bind(...batch,admin?1:0,session.staffId,...(f.olt?[Number(f.olt)]:[])).all<{customer_id:number;device_id:number}>();
   for(const row of mapped.results||[])lookup.set(row.customer_id,olts.find(d=>d.id===row.device_id)?.name||"—");
  }
  for(const c of clients)c.olt_name=lookup.get(c.id)||null;
 }
 return {clients,stats,options:{olts,zones:zonesR.results||[],subZones:subZonesR.results||[],boxes:boxesR.results||[],servers:(serversR.results||[]).map(o=>o.value),protocols:(protocolsR.results||[]).map(o=>o.value),types:(typesR.results||[]).map(o=>o.value)},
         f,matching,currentPage,totalPages,canOlt,canAccounting,canViewAllocatedIp:admin,availability:network.availability};
}
const card:React.CSSProperties={padding:16,background:"var(--surface,#fff)",border:"1px solid var(--line,#deebf1)",borderRadius:12};
const input:React.CSSProperties={padding:"9px 10px",width:"100%",minWidth:0,border:"1px solid var(--line,#cfdce6)",borderRadius:8,background:"var(--surface,#fff)",color:"inherit",fontSize:12};
const label:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"var(--muted,#607387)"};
const button:React.CSSProperties={padding:"9px 13px",borderRadius:8,border:0,background:"#123d5b",color:"#fff",fontSize:12,fontWeight:700,cursor:"pointer"};
function bd(v:string|null){
 if(!v)return "—";
 const n=v.replace(" ","T"),d=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(n)?n:n+"Z");
 return Number.isFinite(d.getTime())?d.toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hour12:false}):"—";
}
function duration(v:string|null,status:string){
 if(!v||status==="unknown")return "—";
 const iso=v.replace(" ","T"),d=new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso)?iso:iso+"Z");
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
 const {clients,stats,options,f,matching,currentPage,totalPages,canOlt,canAccounting,canViewAllocatedIp,availability}=useLoaderData<typeof loader>();
 const revalidator=useRevalidator();
 const navigation=useNavigation();
 useEffect(()=>{
   let stopped=false,inFlight=false;
   const refresh=async()=>{
     if(stopped||document.visibilityState!=="visible"||revalidator.state!=="idle"||navigation.state!=="idle"||inFlight)return;
     inFlight=true;
     try{await revalidator.revalidate();}catch{/* React Router owns loader error presentation. */}
     finally{inFlight=false;}
   };
   const timer=window.setInterval(()=>{void refresh();},30_000);
   document.addEventListener("visibilitychange",refresh);
   return()=>{stopped=true;window.clearInterval(timer);document.removeEventListener("visibilitychange",refresh);};
 },[revalidator,navigation.state]);
 const ipState=(value:ClientNetworkObservation["ip_state"]|undefined)=>tr(value==="live"?"Fresh PPPoE sample":value==="stale"?"Stale accounting":value==="ambiguous"?"Multiple active sessions":value==="offline"?"Session no longer current":value==="unavailable"?"Accounting unavailable":"Waiting for accounting");
 const rate=(value:number|null|undefined)=>value===null||value===undefined?"—":(value/1_000_000).toLocaleString("en-BD",{maximumFractionDigits:3})+" Mbps";
 const pageLink=(page:number,status=f.status)=>{const p=new URLSearchParams();
   for(const [k,v] of Object.entries(f))if(v&&k!=="status")p.set(k,v);
   if(status)p.set("status",status);p.set("page",String(page));return "/network/online-clients?"+p.toString();};
 const select=(name:string,values:{value:string;label:string}[],all:string,translateValues=false)=><select name={name} style={input} defaultValue={String(f[name as keyof typeof f]||"")} key={name+":"+f[name as keyof typeof f]}>
   <option value="">{tr(all)}</option>{values.map(v=><option key={v.value} value={v.value}>{translateValues?tr(v.label):v.label}</option>)}
 </select>;
 const nameOpt=(items:Option[])=>items.map(i=>({value:String(i.id),label:i.name}));
 const stringOpt=(items:string[])=>items.map(i=>({value:i,label:i}));
 return <div data-erp-style="item:network-online-clients" style={{maxWidth:1600,margin:"0 auto",display:"grid",gap:14}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
   <div><div style={{fontSize:12,color:"#6c7b8c"}}>{tr("Network / Client Monitoring")}</div><h1 style={{fontSize:25,color:"inherit",margin:"5px 0"}}>{tr("Online Clients Monitoring")}</h1><p style={{margin:0,fontSize:12,color:"#657588"}}>{tr("MikroTik PPPoE monitoring · ERP data")}</p></div>
   <div style={{display:"flex",gap:8}}>{canOlt&&<Link to="/network/olt-dashboard" style={{...button,background:"#0d7f75"}}>{tr("OLT Dashboard")}</Link>}<button style={button} onClick={()=>revalidator.revalidate()} disabled={revalidator.state!=="idle"} type="button">{revalidator.state==="idle"?tr("↻ Refresh"):tr("Refreshing…")}</button></div>
  </header>
  <section data-erp-style="item:client-monitoring-source" style={{...card,padding:12,fontSize:12}}>
   <p style={{margin:"0 0 7px"}}>{tr("Counts use verified ERP client checks from the last 5 minutes. The separate portal.jupiterbd.net monitoring database is not connected. Stale status is shown as Unknown, not Offline.")}</p>
   <p style={{margin:0}}>{tr("Refreshes every 30 seconds while this page is visible. Live PPPoE IP and measured rates appear when the existing enabled router accounting sender delivers fresh samples.")}</p>
   {(!availability.sessions||!availability.usage)&&<p role="status">{tr("Some accounting data is unavailable. Client monitoring will retry automatically.")}</p>}
   {canAccounting&&<Link to="/network/accounting" style={{textDecoration:"underline"}}>{tr("View accounting source status")}</Link>}
  </section>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10}}>
   {([["Total Users",stats.total,"#0988b8"],["Online Users",stats.online,"#0c9a94"],["Offline Users",stats.offline,"#50616c"],["Unknown / Stale",stats.unknown,"#b58219"]] as const).map(([name,value,color])=><div key={name} style={{...card,border:0,background:color,color:"#fff"}}><div style={{fontSize:12,fontWeight:700}}>{tr(name)}</div><strong style={{fontSize:28}}>{Number(value).toLocaleString("en-BD")}</strong></div>)}
  </div>
  <section data-erp-style="item:client-monitoring-filters" style={card}>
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
  <section data-erp-style="item:client-monitoring-results" style={{...card,padding:0,overflow:"hidden"}}>
   <div style={{overflowX:"auto"}}><table style={{borderCollapse:"collapse",fontSize:12,minWidth:1450,width:"100%"}}>
    <thead><tr style={{background:"#23445b",color:"#fff",textAlign:"left"}}>{["Code / PPPoE","Client","Live PPPoE IP","Download / Upload",...(canViewAllocatedIp?["Saved allocation"]:[]),"Zone / Sub Zone / Box","Server / Protocol","Profile / Package","Connection Type","Status","OLT Mapping","Duration","Last Checked"].map(t=><th key={t} style={{padding:"11px 9px",whiteSpace:"nowrap"}}>{tr(t)}</th>)}</tr></thead>
    <tbody>{clients.map(c=><tr key={c.id} style={{borderBottom:"1px solid #e5edf3"}}>
     <td style={{padding:9}}><strong>{c.client_code||"—"}</strong><div>{c.username||"—"}</div></td>
     <td style={{padding:9}}><Link to={"/customers/"+c.id} style={{color:"#116597",fontWeight:700}}>{c.name}</Link><div style={{color:"#68798a"}}>{c.phone||"—"}</div><Link to={"/customers/"+c.id+"?tab=monitoring"} style={{textDecoration:"underline"}}>{tr("Monitoring")}</Link></td>
     <td data-erp-style="item:client-live-pppoe-ip" style={{padding:9}}><strong>{c.network?.live_pppoe_ip||"—"}</strong><div style={{color:"var(--muted,#68798a)",fontSize:11}}>{ipState(c.network?.ip_state)}</div><small>{bd(c.network?.ip_checked_at||null)}</small></td>
     <td data-erp-style="item:client-live-traffic" style={{padding:9,whiteSpace:"nowrap"}}><div>{tr("Download")}: {rate(c.network?.download_bps)}</div><div>{tr("Upload")}: {rate(c.network?.upload_bps)}</div><small style={{color:"var(--muted,#68798a)"}}>{c.network?.rate_sampled_at?bd(c.network.rate_sampled_at):tr("Waiting for two valid samples")}</small></td>
     {canViewAllocatedIp&&<td data-erp-style="item:client-saved-ip" style={{padding:9}}>{c.network?.allocated_ip||"—"}<div style={{color:"var(--muted,#68798a)",fontSize:11}}>{tr(availability.allocations?"Saved allocation, not live IP":"Saved allocation unavailable")}</div></td>}
     <td style={{padding:9}}>{c.zone_name||"—"}<div style={{color:"#68798a"}}>{[c.sub_zone_name,c.box_name].filter(Boolean).join(" / ")||"—"}</div></td>
     <td style={{padding:9}}>{c.server_name||"—"}<div style={{color:"#68798a"}}>{c.protocol_type||"—"}</div></td>
     <td style={{padding:9}}>{c.mikrotik_profile||c.package_name||"—"}</td>
     <td style={{padding:9}}>{c.connection_type||"—"}</td>
     <td style={{padding:9}}><span style={statusColor(c.live_status)}>{tr(c.live_status==="online"?"Connected":c.live_status==="offline"?"Offline":"Unknown")}</span></td>
     <td style={{padding:9}}>{canOlt?(c.olt_name?c.olt_name:tr("Unmapped")):"—"}</td>
     <td style={{padding:9,whiteSpace:"nowrap"}}>{duration(c.live_status==="online"?c.online_since:c.offline_since,c.live_status)}</td>
     <td style={{padding:9,whiteSpace:"nowrap"}}>{bd(c.last_checked_at)}</td>
    </tr>)}
    {!clients.length&&<tr><td colSpan={canViewAllocatedIp?13:12} style={{padding:22,textAlign:"center",color:"#6b7789"}}>{tr("No matching clients.")}</td></tr>}
    </tbody></table></div>
   <div style={{padding:12,display:"flex",justifyContent:"space-between",alignItems:"center",gap:9,fontSize:12}}>
    <span>{tr("Page {current} / {total}").replace("{current}",String(currentPage)).replace("{total}",String(totalPages))}</span><div style={{display:"flex",gap:7}}>{currentPage>1&&<Link style={button} to={pageLink(currentPage-1)}>{tr("Previous")}</Link>}{currentPage<totalPages&&<Link style={button} to={pageLink(currentPage+1)}>{tr("Next")}</Link>}</div>
   </div>
  </section>
  <p style={{fontSize:11,color:"#708297",margin:0}}>{tr("Read-only view. PPPoE status is not optical LOS, RX or TX verification. No router configuration, billing, or scheduler changes are made.")}</p>
  <p style={{fontSize:11,color:"var(--muted,#708297)",margin:0}}>{tr("Live PPPoE IP is the subscriber address. Destination IP, port and ASN require separate verified flow records and are not inferred from a PPPoE session.")}</p>
 </div>;
}
