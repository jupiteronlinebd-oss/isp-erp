import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { installationTenant } from "../lib/installation-identity.server";
import { oracleRecordedHistoryMode, pinOraclePrimaryReader, readOracleBtrcDaily, type OracleHistoryEnv, type OraclePrimaryReadSession } from "../lib/oracle-history.server";

type Router={id:number;name:string};
type Sample={period:string;samples:number;average_rx_bps:number;average_tx_bps:number;peak_rx_bps:number;peak_tx_bps:number;first_sample:string;last_sample:string};
const panel:React.CSSProperties={background:"#fff",border:"1px solid #dce6ef",borderRadius:12,padding:15};
const input:React.CSSProperties={padding:"9px 10px",border:"1px solid #cbd5e1",borderRadius:8,background:"#fff",maxWidth:"100%",minWidth:0};
const dateRe=/^\d{4}-\d{2}-\d{2}$/;
const safeDate=(s:string)=>dateRe.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const csvCell=(value:unknown)=>{const raw=String(value??"");const safe=/^\s*[=+@-]/.test(raw)?"'"+raw:raw;return '"'+safe.replaceAll('"','""')+'"';};
const rate=(value:number)=>(Number(value||0)/1e6).toFixed(2);
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)throw new Response("Authentication required",{status:401});
 if(!hasPermission(session,"btrc.traffic_graph.view"))throw new Response("BTRC traffic graph view permission required",{status:403});
 const isAdmin=session.role==="admin"||session.role==="super_admin";
 const url=new URL(request.url);
 const routers=await env.DB.prepare("SELECT DISTINCT r.id,r.name FROM network_ingest_routers r JOIN network_graph_definitions g ON g.device_type='mikrotik' AND g.device_id=r.id AND g.enabled=1 JOIN network_graph_btrc_shares share ON share.graph_id=g.id LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE (?=1 OR (m.id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))) ORDER BY r.name LIMIT 300").bind(isAdmin?1:0,session.staffId).all<Router>();
 let allRouters=routers.results||[];
 const requested=url.searchParams.get("router_id");
 const routerId=requested?Number(requested):Number(allRouters[0]?.id||0);
 if(requested&&(!Number.isSafeInteger(routerId)||routerId<=0))throw new Response("Invalid router",{status:400});
 if(routerId&&!allRouters.some(r=>Number(r.id)===routerId))throw new Response("Router not available to your assigned branch/POP",{status:403});
 let interfaces=routerId?(await env.DB.prepare("SELECT g.interface_name AS name FROM network_graph_definitions g JOIN network_graph_btrc_shares share ON share.graph_id=g.id WHERE g.device_type='mikrotik' AND g.device_id=? AND g.enabled=1 ORDER BY g.interface_name LIMIT 300").bind(routerId).all<{name:string}>()).results||[]:[];
 const requestedInterface=url.searchParams.get("interface")||"";
 if(requestedInterface&&!interfaces.some(p=>p.name===requestedInterface))throw new Response("This interface graph was not approved for BTRC access",{status:403});
 const selectedInterface=requestedInterface||interfaces[0]?.name||"";
 const dateNow=new Date(Date.now()+6*3600000).toISOString().slice(0,10);
 const sevenDaysAgo=new Date(Date.now()-6*24*3600000+6*3600000).toISOString().slice(0,10);
 const from=url.searchParams.get("from")||sevenDaysAgo,to=url.searchParams.get("to")||dateNow;
 if(!safeDate(from)||!safeDate(to)||Date.parse(from)>Date.parse(to)||Date.parse(to)-Date.parse(from)>365*86400000)throw new Response("Select a valid date range of up to one year",{status:400});
 let samples:Sample[]=[];
 let oracleSource=false;
 let effectiveSession=session;
 if(routerId&&selectedInterface){
  const historyEnv=env as AuthEnv & OracleHistoryEnv;
  let historyMode:ReturnType<typeof oracleRecordedHistoryMode>;
  try { historyMode=oracleRecordedHistoryMode(historyEnv); }
  catch { throw new Response("Recorded history is temporarily unavailable",{status:503}); }
  oracleSource=historyMode!=="disabled";
  if(oracleSource){
   if(url.searchParams.get("format")==="csv"&&!hasPermission(session,"btrc.traffic_graph.export"))throw new Response("BTRC graph export permission required",{status:403});
   const tenant=await installationTenant(env);
   const ownership=await env.DB.prepare("SELECT 1 AS allowed FROM network_ingest_routers r WHERE r.id=? AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.mikrotik_router_id AND m.tenant_id<>?)").bind(routerId,tenant).first();
   if(!ownership)throw new Response("Router not available to this installation",{status:403});
   const recheck=async()=>{
    // A fresh request bypasses the request-local session cache. Repeat the
    // exact graph/share/Branch/POP and tenant checks for each primary read.
    const current=await getStaffSession(env,new Request(request));
    if(!current||current.staffId!==session.staffId||!hasPermission(current,"btrc.traffic_graph.view")||
       (url.searchParams.get("format")==="csv"&&!hasPermission(current,"btrc.traffic_graph.export")))throw new Response("BTRC access is no longer available",{status:403});
    if(await installationTenant(env)!==tenant)throw new Response("Installation identity changed",{status:403});
    const currentScope=await env.DB.prepare("SELECT 1 AS allowed FROM network_ingest_routers r JOIN network_graph_definitions g ON g.device_type='mikrotik' AND g.device_id=r.id AND g.enabled=1 JOIN network_graph_btrc_shares share ON share.graph_id=g.id LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE r.id=? AND g.interface_name=? AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers owner WHERE owner.router_id=r.mikrotik_router_id AND owner.tenant_id<>?) AND (?=1 OR (m.id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))) LIMIT 1").bind(routerId,selectedInterface,tenant,current.role==="admin"||current.role==="super_admin"?1:0,current.staffId).first();
    if(!currentScope)throw new Response("Graph access is no longer available",{status:403});
    return current;
   };
   try {
    let primary:OraclePrimaryReadSession|undefined;
    let minimumThroughId:number;
    if(historyMode==="primary"){
     primary=await pinOraclePrimaryReader(historyEnv,env.DB,tenant,async()=>{await recheck();});
     minimumThroughId=primary.throughIds.network_traffic_samples;
    }else{
     const rawEnv=env as typeof env & import("../lib/raw-history-source.server").RawHistorySourceEnv;
     const rawSource=rawEnv.RAW_HISTORY_SOURCE_MODE&&rawEnv.RAW_HISTORY_SOURCE_MODE!=="disabled"
       ?await (await import("../lib/raw-history-source.server")).resolveRawHistorySource(rawEnv):env.DB;
     const latest=await rawSource.prepare("SELECT COALESCE(MAX(id),0) AS through_id FROM network_traffic_samples").first<{through_id:number}>();
     if(!latest||!Number.isSafeInteger(latest.through_id)||latest.through_id<0)throw new Error("Recorded history unavailable");
     minimumThroughId=latest.through_id;
    }
    samples=(await readOracleBtrcDaily(historyEnv,{tenant,routerId,interfaceName:selectedInterface,from,to,minimumThroughId},primary)).rows;
   }catch(error){
    if(error instanceof Response)throw error;
    throw new Response("Recorded history is temporarily unavailable",{status:503,headers:{"Cache-Control":"private, no-store"}});
   }
   const current=await recheck();
   effectiveSession=current;
   allRouters=(await env.DB.prepare("SELECT DISTINCT r.id,r.name FROM network_ingest_routers r JOIN network_graph_definitions g ON g.device_type='mikrotik' AND g.device_id=r.id AND g.enabled=1 JOIN network_graph_btrc_shares share ON share.graph_id=g.id LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers owner WHERE owner.router_id=r.mikrotik_router_id AND owner.tenant_id<>?) AND (?=1 OR (m.id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=m.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=m.pop_id)))) ORDER BY r.name LIMIT 300").bind(tenant,current.role==="admin"||current.role==="super_admin"?1:0,current.staffId).all<Router>()).results||[];
   interfaces=(await env.DB.prepare("SELECT g.interface_name AS name FROM network_graph_definitions g JOIN network_graph_btrc_shares share ON share.graph_id=g.id WHERE g.device_type='mikrotik' AND g.device_id=? AND g.enabled=1 ORDER BY g.interface_name LIMIT 300").bind(routerId).all<{name:string}>()).results||[];
   if(!allRouters.some(r=>Number(r.id)===routerId)||!interfaces.some(p=>p.name===selectedInterface))throw new Response("Graph access is no longer available",{status:403});
  }else{
  const result=await env.DB.prepare(
   "SELECT strftime('%Y-%m-%d',datetime(source_timestamp,'+6 hours')) AS period, COUNT(*) AS samples, "+
   "AVG(rx_bps) AS average_rx_bps,AVG(tx_bps) AS average_tx_bps,MAX(rx_bps) AS peak_rx_bps,MAX(tx_bps) AS peak_tx_bps, "+
   "MIN(source_timestamp) AS first_sample,MAX(source_timestamp) AS last_sample "+
   "FROM network_traffic_samples WHERE router_id=? AND interface_name=? AND "+
   "datetime(source_timestamp)>=datetime(?,'-6 hours') AND datetime(source_timestamp)<datetime(?,'+1 day','-6 hours') "+
   "GROUP BY period ORDER BY period LIMIT 366").bind(routerId,selectedInterface,from,to).all<Sample>();
  samples=(result.results||[]).map(r=>({...r,samples:Number(r.samples),average_rx_bps:Number(r.average_rx_bps),average_tx_bps:Number(r.average_tx_bps),peak_rx_bps:Number(r.peak_rx_bps),peak_tx_bps:Number(r.peak_tx_bps)}));
  }
 }
 const exportAllowed=hasPermission(effectiveSession,"btrc.traffic_graph.export");
 if(url.searchParams.get("format")==="csv"){
  if(!exportAllowed)throw new Response("BTRC graph export permission required",{status:403});
  if(!routerId||!selectedInterface||!samples.length)throw new Response("No recorded traffic samples to export",{status:404});
  const header=["Period (Asia/Dhaka)","Router","Interface","Sample count","Average RX Mbps","Average TX Mbps","Peak RX Mbps","Peak TX Mbps","First Sample (UTC)","Last Sample (UTC)"];
  const routerName=allRouters.find(r=>r.id===routerId)?.name||"";
  const csv=[header.map(csvCell).join(","),...samples.map(r=>[r.period,routerName,selectedInterface,r.samples,rate(r.average_rx_bps),rate(r.average_tx_bps),rate(r.peak_rx_bps),rate(r.peak_tx_bps),r.first_sample,r.last_sample].map(csvCell).join(","))].join("\r\n");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"btrc.traffic_graph.export","btrc","router",String(routerId),JSON.stringify({interface:selectedInterface,from,to,recorded_days:samples.length,source:oracleSource?"oracle:network_traffic_samples":"network_traffic_samples"})).run();
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-BTRC-traffic-'+from+'-'+to+'.csv"',"Cache-Control":"private, no-store"}});
 }
 return {routers:allRouters,routerId,interfaces,selectedInterface,from,to,samples,exportAllowed};
}
function BtrcTrafficChart({rows}:{rows:Sample[]}){
 const {t}=useUiLanguage();
 if(!rows.length)return <p style={{color:"#64748b",fontSize:13}}>{t("No actual traffic samples for this router/interface and date range. Nothing is estimated or filled in.")}</p>;
 const W=870,H=278,L=48,R=16,T=18,B=48,max=Math.max(1,...rows.flatMap(r=>[r.average_rx_bps,r.average_tx_bps]));
 const x=(i:number)=>rows.length===1?W/2:L+i*(W-L-R)/(rows.length-1);
 const y=(val:number)=>T+(1-val/max)*(H-T-B);
 const path=(k:"average_rx_bps"|"average_tx_bps")=>rows.map((r,i)=>(i?"L":"M")+x(i).toFixed(1)+","+y(r[k]).toFixed(1)).join(" ");
 return <div style={{width:"100%",overflowX:"auto"}}>
  <svg viewBox={"0 0 "+W+" "+H} role="img" aria-label={t("Read-only average network throughput by day")} style={{width:"100%",minWidth:330,height:"auto",display:"block"}}>
   {[0,1,2,3,4].map(i=><g key={i}><line x1={L} x2={W-R} y1={T+i*(H-T-B)/4} y2={T+i*(H-T-B)/4} stroke="#e2e8f0"/><text x="0" y={T+4+i*(H-T-B)/4} fontSize={10} fill="#64748b">{rate(max*(1-i/4))}</text></g>)}
   <path d={path("average_rx_bps")} stroke="#0284c7" strokeWidth={3} fill="none"/>
   <path d={path("average_tx_bps")} stroke="#7c3aed" strokeWidth={3} fill="none"/>
   {rows.map((r,i)=><g key={r.period}><circle cx={x(i)} cy={y(r.average_rx_bps)} r={3} fill="#0284c7"><title>{r.period+" RX avg "+rate(r.average_rx_bps)+" Mbps"}</title></circle><circle cx={x(i)} cy={y(r.average_tx_bps)} r={3} fill="#7c3aed"><title>{r.period+" TX avg "+rate(r.average_tx_bps)+" Mbps"}</title></circle><text x={x(i)} y={H-15} textAnchor="middle" fill="#64748b" fontSize={9}>{rows.length<11||i%Math.ceil(rows.length/8)===0?r.period.slice(5):""}</text></g>)}
  </svg><p style={{fontSize:11,color:"#64748b"}}><span style={{color:"#0284c7"}}>● {t("RX daily average")}</span>　<span style={{color:"#7c3aed"}}>● {t("TX daily average")}</span> · {t("Mbps (mean of recorded samples)")}</p>
 </div>;
}
export default function BtrcTrafficGraph(){
 const {t}=useUiLanguage();
 const d=useLoaderData<typeof loader>();
 const exportParams=new URLSearchParams({router_id:String(d.routerId),interface:d.selectedInterface,from:d.from,to:d.to,format:"csv"});
 return <main style={{maxWidth:1300,margin:"auto",padding:"20px 14px",display:"grid",gap:14,color:"#173047"}}>
  <header><small>{t("JupiterBD ERP / BTRC & Compliance")}</small><h1 style={{fontSize:24,margin:"7px 0"}}>{t("BTRC Network Traffic Graph")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{t("Only explicitly approved interface graphs · Read-only measured bandwidth evidence · Monthly DIS remains separate")}</p></header>
  <section style={panel}><form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,alignItems:"end"}}>
   <label style={{fontSize:12,fontWeight:700}}>{t("Router")}<select name="router_id" defaultValue={String(d.routerId||"")} onChange={e=>{const field=e.currentTarget.form?.elements.namedItem("interface");if(field&&"value" in field)field.value="";}} style={{...input,width:"100%"}}>{d.routers.length?d.routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>):<option value="">{t("No accessible routers")}</option>}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("Interface")}<select name="interface" defaultValue={d.selectedInterface} style={{...input,width:"100%"}}>{d.interfaces.length?d.interfaces.map(p=><option key={p.name} value={p.name}>{p.name}</option>):<option value="">{t("No shared interface graphs")}</option>}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("From")}<input name="from" type="date" defaultValue={d.from} style={{...input,width:"100%"}}/></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("To")}<input name="to" type="date" defaultValue={d.to} style={{...input,width:"100%"}}/></label>
   <button style={{...input,background:"#174761",color:"#fff",cursor:"pointer",fontWeight:700}}>{t("Show Recorded Traffic")}</button>
  </form>
  <p style={{fontSize:11,color:"#64748b",marginBottom:0}}>{t("Max 1-year date range. Only Admin-approved shared interface graphs appear here. Branch/POP access is enforced; exports require separate permission and create audit entries.")}</p></section>
  <section style={panel}><div style={{display:"flex",gap:12,justifyContent:"space-between",flexWrap:"wrap",alignItems:"center"}}><h2 style={{fontSize:17,margin:0}}>{t("Daily Throughput Evidence")}</h2>{d.exportAllowed&&d.samples.length>0?<a style={{...input,fontWeight:700,color:"#0369a1"}} href={"/reports/btrc-traffic-graph?"+exportParams}>{t("Export Evidence CSV")}</a>:null}</div><p style={{fontSize:12,color:"#64748b"}}>{d.samples.reduce((sum,r)=>sum+r.samples,0).toLocaleString()} {t("actual sampled records")} · {d.samples.length} {t("days with samples")}</p><BtrcTrafficChart rows={d.samples}/></section>
  <section style={panel}><h2 style={{fontSize:17,marginTop:0}}>{t("Daily Evidence Table")}</h2>{d.samples.length?<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:660}}><thead><tr>{["Date (BDT)","Samples","Avg RX Mbps","Avg TX Mbps","Peak RX Mbps","Peak TX Mbps"].map(x=><th key={x} style={{padding:8,textAlign:"left",background:"#f1f5f9"}}>{t(x)}</th>)}</tr></thead><tbody>{d.samples.map(r=><tr key={r.period}>{[r.period,r.samples,rate(r.average_rx_bps),rate(r.average_tx_bps),rate(r.peak_rx_bps),rate(r.peak_tx_bps)].map((x,i)=><td key={i} style={{padding:8,borderBottom:"1px solid #edf2f7"}}>{x}</td>)}</tr>)}</tbody></table></div>:<p style={{color:"#64748b",fontSize:12}}>{t("No recorded rows.")}</p>}</section>
  <footer style={{fontSize:12,color:"#64748b"}}>{t("Scope: observed router-interface traffic samples only. A daily average or peak is not a complete utilisation or customer consumption total. Missing samples are not zero usage. The BTRC Monthly DIS Report remains the separate regulatory submission source; verify the regulator\u0027s latest prescribed format before submission.")}</footer>
 </main>;
}
