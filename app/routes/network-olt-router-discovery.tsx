import type { LoaderFunctionArgs } from "react-router";
import { Link, redirect, useLoaderData, useRevalidator } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

type Olt={id:number;name:string;vendor:string|null;model:string|null;management_host:string|null;management_port:number|null;ip_address:string|null;branch_name:string|null;pop_name:string|null};
type Observation={device_id:number|null;router_id:number;router_name:string;management_ip:string|null;
 advertised_identity:string|null;advertised_platform:string|null;mac_address:string|null;local_interface:string|null;
 match_basis:string;last_seen_at:string;seen_count:number};
type Router={id:number;name:string;connection_mode:string;last_seen_at:string|null;agent_version:string|null;last_discovery_at:string|null;last_neighbor_count:number|null};
type Assigned={device_id:number;router_name:string;mikrotik_router_id:number|null};
type Inferred={device_id:number;router_id:number;router_name:string;customer_count:number;mapping_sources:string|null};
const fresh=(value:string|null)=>value!==null&&Date.now()-Date.parse(value.replace(" ","T")+"Z")<=15*60*1000;
const bd=(value:string|null)=>{
 if(!value)return "—";
 const d=new Date(value.replace(" ","T")+"Z");
 return Number.isFinite(d.getTime())?d.toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}):"—";
};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request);
 if(!session)throw redirect("/login");
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!admin&&!hasPermission(session,"network.olt.view"))throw new Response("OLT view permission required",{status:403});
 const db=env.DB;
 const [oltsR,routersR]=await Promise.all([
  db.prepare("SELECT d.id,d.name,coalesce(d.vendor,d.brand) AS vendor,d.model,d.management_host,d.management_port,d.ip_address,b.name AS branch_name,p.name AS pop_name "+
   "FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id "+
   "WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND "+
   "(?=1 OR EXISTS (SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) ORDER BY d.name LIMIT 500")
   .bind(admin?1:0,session.staffId).all<Olt>(),
  db.prepare("SELECT r.id,r.name,r.connection_mode,t.last_seen_at,t.agent_version,run.last_received_at AS last_discovery_at,run.last_neighbor_count "+
   "FROM erp_mikrotik_routers r LEFT JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id "+
   "LEFT JOIN olt_router_discovery_runs run ON run.router_id=r.id WHERE r.is_active=1 AND "+
   "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id))) "+
   "ORDER BY r.name LIMIT 500").bind(admin?1:0,session.staffId).all<Router>().catch(()=>({results:[] as Router[]}))
 ]);
 const olts=oltsR.results||[],routers=routersR.results||[];
 const ids=olts.map(d=>d.id);
 const placeholders=ids.map(()=>"?").join(",");
 const [obsR,assignedR,candidatesR,inferredR]=await Promise.all([
  ids.length?db.prepare("SELECT o.device_id,o.router_id,r.name AS router_name,o.management_ip,o.advertised_identity,o.advertised_platform,o.mac_address,o.local_interface,o.match_basis,o.last_seen_at,o.seen_count "+
   "FROM olt_router_observations o JOIN erp_mikrotik_routers r ON r.id=o.router_id WHERE o.device_id IN ("+placeholders+") AND "+
   "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id))) "+
   "ORDER BY o.last_seen_at DESC LIMIT 3000").bind(...ids,admin?1:0,session.staffId).all<Observation>().catch(()=>({results:[] as Observation[]})):Promise.resolve({results:[] as Observation[]}),
  ids.length?db.prepare("SELECT m.device_id,ir.name AS router_name,ir.mikrotik_router_id FROM network_ingest_device_map m JOIN network_ingest_routers ir ON ir.id=m.router_id WHERE m.device_id IN ("+placeholders+") AND (?=1 OR EXISTS (SELECT 1 FROM erp_mikrotik_routers r JOIN staff_branch_scopes s ON s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id) WHERE r.id=ir.mikrotik_router_id AND s.staff_id=?))").bind(...ids,admin?1:0,session.staffId).all<Assigned>().catch(()=>({results:[] as Assigned[]})):Promise.resolve({results:[] as Assigned[]}),
  db.prepare("SELECT o.device_id,o.router_id,r.name AS router_name,o.management_ip,o.advertised_identity,o.advertised_platform,o.mac_address,o.local_interface,o.match_basis,o.last_seen_at,o.seen_count "+
   "FROM olt_router_observations o JOIN erp_mikrotik_routers r ON r.id=o.router_id WHERE o.device_id IS NULL AND "+
   "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id))) "+
   "ORDER BY o.last_seen_at DESC LIMIT 100").bind(admin?1:0,session.staffId).all<Observation>().catch(()=>({results:[] as Observation[]})),
  ids.length?db.prepare(
   "WITH links AS ("+
   "SELECT p.device_id,pc.customer_id,'PON mapping' AS source FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id "+
   "WHERE pc.customer_id IS NOT NULL AND p.device_id IN ("+placeholders+") "+
   "UNION ALL "+
   "SELECT d.id AS device_id,cn.customer_id,'Device inventory' AS source FROM customer_network_devices cn "+
   "JOIN network_devices d ON lower(trim(cn.olt_name))=lower(trim(d.name)) "+
   "WHERE cn.status!='retired' AND cn.customer_id IS NOT NULL AND trim(coalesce(cn.olt_name,''))<>'' "+
   "AND d.id IN ("+placeholders+") "+
   "AND (SELECT COUNT(*) FROM network_devices other WHERE lower(trim(other.name))=lower(trim(d.name)) AND "+
   "(other.device_type='olt' OR (other.device_type IS NULL AND lower(other.type)='olt')))=1 "+
   ") "+
   "SELECT l.device_id,r.id AS router_id,r.name AS router_name,COUNT(DISTINCT c.id) AS customer_count,"+
   "GROUP_CONCAT(DISTINCT l.source) AS mapping_sources FROM links l "+
   "JOIN customers c ON c.id=l.customer_id AND c.archived_at IS NULL "+
   "LEFT JOIN packages pkg ON pkg.id=c.package_id "+
   "LEFT JOIN customer_network_devices cnr ON cnr.customer_id=c.id AND cnr.router_id IS NOT NULL AND cnr.status!='retired' "+
   "JOIN erp_mikrotik_routers r ON r.id=COALESCE(cnr.router_id,c.mikrotik_router_id,pkg.mikrotik_router_id) AND r.is_active=1 "+
   "WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) "+
   "GROUP BY l.device_id,r.id,r.name ORDER BY l.device_id,customer_count DESC"
  ).bind(...ids,...ids,admin?1:0,session.staffId).all<Inferred>().catch(()=>({results:[] as Inferred[]})):Promise.resolve({results:[] as Inferred[]})
 ]);
 const observations=obsR.results||[],assigned=assignedR.results||[],candidates=candidatesR.results||[],inferred=inferredR.results||[];
 return {olts,routers,observations,assigned,candidates,inferred};
}
const card:React.CSSProperties={padding:16,background:"#fff",border:"1px solid #dae4ed",borderRadius:12};
const small:React.CSSProperties={fontSize:12,color:"#5e7386"};
const tag=(good:boolean):React.CSSProperties=>({fontSize:11,fontWeight:700,padding:"4px 8px",borderRadius:7,background:good?"#dcfce7":"#eef2f7",color:good?"#166534":"#526478"});
export default function OltRouterDiscovery(){
 const {olts,routers,observations,assigned,candidates,inferred}=useLoaderData<typeof loader>();
 const revalidator=useRevalidator();
 const linked=new Map<number,Observation[]>();
 for(const o of observations)linked.set(o.device_id!,[...(linked.get(o.device_id!)||[]),o]);
 const mapped=new Map(assigned.map(x=>[x.device_id,x]));
 const clientEvidence=new Map<number,Inferred[]>();
 for(const row of inferred)clientEvidence.set(row.device_id,[...(clientEvidence.get(row.device_id)||[]),row]);
 const detected=olts.filter(o=>(linked.get(o.id)||[]).some(x=>fresh(x.last_seen_at)));
 const outdatedAgents=routers.filter(r=>{
   const m=/^(\d+)\.(\d+)/.exec(r.agent_version||"");
   return !m||Number(m[1])<1||(Number(m[1])===1&&Number(m[2])<18);
 });
 const noIp=olts.filter(o=>!o.management_host&&!o.ip_address);
 const sharedHostCounts=new Map<string,number>();
 for(const olt of olts){const host=(olt.management_host||"").trim().toLowerCase();if(host)sharedHostCounts.set(host,(sharedHostCounts.get(host)||0)+1);}
 const sharedManagement=olts.filter(o=>(sharedHostCounts.get((o.management_host||"").trim().toLowerCase())||0)>=2);
 const noDirectNeighbors=routers.filter(r=>fresh(r.last_discovery_at)&&Number(r.last_neighbor_count)===0);
 const agentReadyWithoutDiscovery=routers.filter(r=>/^1\.(?:1[89]|[2-9]\d)(?:\.|$)/.test(r.agent_version||"")&&!fresh(r.last_discovery_at));
 const noMapping=olts.filter(o=>!(clientEvidence.get(o.id)||[]).length && !mapped.has(o.id));
 return <main style={{maxWidth:1280,display:"grid",gap:14,color:"#18374e",margin:"0 auto"}}>
  <header style={{display:"flex",justifyContent:"space-between",flexWrap:"wrap",alignItems:"center",gap:12}}>
   <div><div style={{fontSize:11,fontWeight:800,letterSpacing:1.5,color:"#0a8079"}}>OLT MANAGER / ROUTER DISCOVERY</div>
     <h1 style={{fontSize:25,margin:"7px 0 5px"}}>Router-wise OLT Auto Discovery</h1>
     <p style={{...small,margin:0}}>যে MikroTik Router-এর Neighbor তালিকায় OLT পাওয়া যায়, তার অধীনে OLT দেখানো হবে।</p>
   </div>
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
    <button type="button" style={{padding:"9px 13px",background:"#123d5a",color:"#fff",border:0,borderRadius:9,fontWeight:700,cursor:"pointer"}} disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}>{revalidator.state==="idle"?"↻ Refresh":"Refreshing…"}</button>
    <Link to="/modules/olts" style={{...tag(false),padding:"10px 14px"}}>OLT Settings</Link>
    <Link to="/network/olt-dashboard" style={{...tag(false),padding:"10px 14px"}}>Dashboard</Link>
   </div>
  </header>
  <section style={{padding:13,background:"#e9f6fb",border:"1px solid #b9dae8",borderRadius:10,fontSize:12,color:"#24556c"}}>
   RouterOS Neighbor Discovery (LLDP/MNDP)-এর প্রমাণ দিয়ে OLT–Router relationship চিহ্নিত করা হয়। এটি একাধিক uplink বা L3 hop-এর সম্পূর্ণ physical topology প্রমাণ করে না।
   পুরোনো Router Agent-এ neighbor collection না থাকলে সেটি আগে আপডেট করতে হবে। শুধু Router-এর HTTP/HTTPS heartbeat দিয়ে OLT খুঁজে পাওয়া যায় না।
  </section>
  {(outdatedAgents.length>0||noIp.length>0||noMapping.length>0||sharedManagement.length>0||noDirectNeighbors.length>0||agentReadyWithoutDiscovery.length>0)&&<section style={{...card,borderLeft:"4px solid #c5791c",background:"#fffaf1"}}>
   <h2 style={{fontSize:17,margin:"0 0 7px"}}>Why are Router / OLT matches showing zero?</h2>
   {outdatedAgents.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{outdatedAgents.length} Router Agent(s) do not report neighbor discovery yet.</strong> Current versions: {outdatedAgents.map(r=>r.name+" ("+(r.agent_version||"unknown")+")").join(", ")}.
    Existing RouterOS Agent must support version 1.19 neighbor reporting; deploying GitHub code alone does not upgrade private routers.
   </p>}
   {agentReadyWithoutDiscovery.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{agentReadyWithoutDiscovery.length} upgraded Router Agent(s) have not delivered a recent OLT discovery report.</strong> A working PPPoE poll and a usable LLDP/neighbor report are separate checks.
   </p>}
   {noDirectNeighbors.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{noDirectNeighbors.length} Router(s) sent a discovery report without recognizable OLT peers.</strong> An OLT connected behind a Switch or routed management endpoint might not advertise directly to MikroTik Neighbor Discovery.
   </p>}
   {sharedManagement.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{sharedManagement.length} OLTs use a management host shared with another registered OLT.</strong> Distinct public management ports do not provide unique evidence of a Layer-2 Router/OLT link. Shared-IP matches remain ambiguous until independently verified.
   </p>}
   {noMapping.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{noMapping.length} OLT(s) have no mapped PPPoE customers or existing Router assignment.</strong>
    Customer-to-OLT links must exist through PON mapping or a uniquely matched Customer Device Inventory OLT name before router inference is possible.
   </p>}
   {noIp.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{noIp.length} OLT(s) have no Management Host set.</strong> Router neighbor matching needs a distinct reachable management IP or independently reported device-local IP to verify a registered device.
   </p>}
   <p style={{...small,margin:"6px 0 0"}}>LLDP/MNDP only lists advertised neighbors. OLTs behind a switch or L3 hop may not appear even with an updated Agent. No router settings are modified on this page.</p>
  </section>}
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(185px,1fr))",gap:10}}>
   {([["Registered OLT",olts.length],["Recent Router Matches",detected.length],["OLT with PPPoE client mapping",clientEvidence.size],["Unmatched Candidates",candidates.filter(x=>fresh(x.last_seen_at)).length],["Registered Routers",routers.length]] as const).map(([name,num])=>
    <div key={name} style={card}><div style={small}>{name}</div><strong style={{fontSize:29}}>{num}</strong></div>)}
  </div>
  <section style={card}>
   <h2 style={{margin:"0 0 10px",fontSize:17}}>MikroTik Router Discovery Status</h2>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:10}}>
    {routers.map(r=><div key={r.id} style={{padding:12,border:"1px solid #e0e7ed",borderRadius:9}}>
      <div style={{display:"flex",justifyContent:"space-between",gap:8}}><strong>{r.name}</strong><span style={tag(fresh(r.last_discovery_at))}>{fresh(r.last_discovery_at)?"Discovery received":"No fresh discovery"}</span></div>
      <p style={{...small,margin:"8px 0 0"}}>Agent {r.agent_version||"not reported"} · Last agent: {bd(r.last_seen_at)}</p>
      <p style={{...small,margin:"4px 0 0"}}>Last discovery: {bd(r.last_discovery_at)} · OLT hints: {r.last_neighbor_count??"—"}</p>
    </div>)}
    {!routers.length&&<p style={small}>No router registered in your permitted Branch/POP. Register or connect an authorized MikroTik Router Agent.</p>}
   </div>
  </section>
  <section style={card}>
   <h2 style={{margin:"0 0 8px",fontSize:18}}>OLT → Router Relationships</h2>
   <p style={{...small,margin:"0 0 12px"}}>Router evidence comes from authenticated neighbors; PPPoE customer mappings are a separate inference, not physical link proof. Existing assigned mappings remain untouched.</p>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:730,fontSize:12,borderCollapse:"collapse"}}>
    <thead><tr style={{background:"#24465f",color:"#fff",textAlign:"left"}}>{["OLT","Neighbor-observed Router","Router Interface / IP","Discovery","Client-derived Router (inferred)","Assigned Router (existing)"].map(x=><th key={x} style={{padding:10}}>{x}</th>)}</tr></thead>
    <tbody>{olts.map(o=>{
      const rows=(linked.get(o.id)||[]).filter(x=>fresh(x.last_seen_at));
      const uniqueRouterIds=new Set(rows.map(x=>x.router_id));
      const assignedRouter=mapped.get(o.id);
      const evidence=clientEvidence.get(o.id)||[];
      const conflict=uniqueRouterIds.size>1;
      return <tr key={o.id} style={{borderBottom:"1px solid #e3ebf2"}}>
       <td style={{padding:10}}><strong>{o.name}</strong><div style={small}>{[o.vendor,o.model,o.branch_name,o.pop_name].filter(Boolean).join(" · ")}</div><div style={small}>Management: {o.management_host||"—"}{o.management_port?":"+o.management_port:""}</div>{(sharedHostCounts.get((o.management_host||"").trim().toLowerCase())||0)>=2&&<div style={{fontSize:11,color:"#a46619"}}>Shared management host · IP alone ambiguous</div>}</td>
       <td style={{padding:10}}>{rows.length?rows.map((x,i)=><div key={x.router_id+":"+i}><strong>{x.router_name}</strong></div>):"—"}{conflict&&<span style={{color:"#ad3b3b",fontSize:11,fontWeight:800}}>Multiple routers observed — verify uplink</span>}</td>
       <td style={{padding:10}}>{rows.length?rows.map((x,i)=><div key={i}>{x.local_interface||"—"} · {x.management_ip||"—"}</div>):"—"}</td>
       <td style={{padding:10}}><span style={tag(rows.length>0)}>{rows.length?"Observed in last 15m":"Not recently observed"}</span><div style={small}>{rows[0]?bd(rows[0].last_seen_at):"—"}</div></td>
       <td style={{padding:10}}>{evidence.length?evidence.map(r=><div key={r.router_id}><strong>{r.router_name}</strong> <span style={small}>({r.customer_count} clients · {r.mapping_sources||"Customer records"})</span></div>):"No customer mapping"}{evidence.length>1&&<span style={{fontSize:11,color:"#ad3b3b"}}>Multiple routers carry mapped clients</span>}</td>
       <td style={{padding:10}}>{assignedRouter?.router_name||"Not manually mapped"}{assignedRouter&&rows.length&&!rows.some(x=>x.router_id===assignedRouter.mikrotik_router_id)&&<div style={{fontSize:11,color:"#ab3548"}}>Existing mapping differs from observation</div>}</td>
      </tr>
    })}
    {!olts.length&&<tr><td colSpan={6} style={{padding:16,color:"#728092"}}>No registered OLT in your Branch/POP scope. Unmatched candidates appear below when neighbors report them.</td></tr>}
    </tbody>
   </table></div>
  </section>
  <section style={card}>
   <h2 style={{margin:"0 0 8px",fontSize:18}}>Discovered / Unmatched OLT Candidates</h2>
   <p style={{...small,margin:"0 0 12px"}}>Only OLT-looking advertisements or ambiguous management-IP matches are included. Unverified neighbors are not added as OLTs automatically.</p>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:620,fontSize:12,borderCollapse:"collapse"}}>
    <thead><tr style={{background:"#24465f",color:"#fff",textAlign:"left"}}>{["Router","Advertised Identity / Platform","Management IP / MAC","Interface","Evidence / Seen"].map(x=><th key={x} style={{padding:10}}>{x}</th>)}</tr></thead>
    <tbody>{candidates.map((x,i)=><tr key={x.router_id+":"+(x.mac_address||x.management_ip||i)} style={{borderBottom:"1px solid #e3ebf2"}}>
      <td style={{padding:10}}>{x.router_name}</td>
      <td style={{padding:10}}><strong>{x.advertised_identity||"—"}</strong><div style={small}>{x.advertised_platform||"—"}</div></td>
      <td style={{padding:10}}>{x.management_ip||"—"}<div style={small}>{x.mac_address||"—"}</div></td>
      <td style={{padding:10}}>{x.local_interface||"—"}</td>
      <td style={{padding:10}}><span style={tag(fresh(x.last_seen_at))}>{x.match_basis==="ambiguous_ip"?"Ambiguous IP":"Potential OLT"}</span><div style={small}>{bd(x.last_seen_at)}</div></td>
     </tr>)}
     {!candidates.length&&<tr><td colSpan={5} style={{padding:16,color:"#748293"}}>No unidentified OLT candidates reported yet. The registered router agent must send neighbor observations.</td></tr>}
    </tbody></table></div>
  </section>
  <p style={{...small,margin:0}}>Read-only discovery does not execute device scans, change router configuration, enable SNMP polling, create OLT records or overwrite existing Router↔OLT assignments.</p>
 </main>;
}
