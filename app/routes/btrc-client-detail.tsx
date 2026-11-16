import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getAdminSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZE = 50;
const headers = ["Client Code","PPPoE Username","Client Name","Client Type","Connection Type","Server / POP","Distributed Point","Status","Activation Date","Bandwidth (Mbps)","Allocated IP","Division","District","Thana","Address","Mobile","Email","Monthly Bill (BDT)"] as const;
type Filters = { q:string; clientType:string; connectionType:string; status:string; zone:string; subZone:string; box:string; server:string; ipType:string; from:string; to:string; page:number };
const validDate = (v:string) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v);
function csvCell(value:unknown){let s=String(value??"");if(/^\s*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
function readFilters(url:URL):Filters {
 const p=url.searchParams;
 const n=(v:string)=>/^\d+$/.test(v)?Number(v):0;
 return {q:(p.get("q")||"").trim().slice(0,100),clientType:(p.get("clientType")||"").slice(0,40),connectionType:(p.get("connectionType")||"").slice(0,40),status:(p.get("status")||"").slice(0,20),zone:(p.get("zone")||"").slice(0,12),subZone:(p.get("subZone")||"").slice(0,12),box:(p.get("box")||"").slice(0,12),server:(p.get("server")||"").slice(0,100),ipType:(p.get("ipType")||"").slice(0,20),from:(p.get("from")||"").slice(0,10),to:(p.get("to")||"").slice(0,10),page:Math.max(1,Math.min(100000,n(p.get("page")||"1")||1))};
}
function whereFor(f:Filters){
 const clauses=["c.archived_at IS NULL"], values:unknown[]=[];
 const add=(sql:string,v:unknown)=>{clauses.push(sql);values.push(v);};
 if(f.q){clauses.push("(c.name LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR c.mobile_number LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR c.address LIKE ? OR c.district LIKE ? OR c.upazila LIKE ?)");for(let i=0;i<9;i++)values.push("%"+f.q+"%");}
 if(f.clientType)add("c.client_type=? ",f.clientType);
 if(f.connectionType)add("c.connection_type=? ",f.connectionType);
 if(["active","inactive","left","blocked"].includes(f.status))add("c.status=?",f.status);
 if(f.zone&&/^\d+$/.test(f.zone))add("z.id=?",Number(f.zone));
 if(f.subZone&&/^\d+$/.test(f.subZone))add("sz.id=?",Number(f.subZone));
 if(f.box&&/^\d+$/.test(f.box))add("b.id=?",Number(f.box));
 if(f.server)add("c.server_name=? ",f.server);
 if(f.from&&validDate(f.from))add("date(c.connection_date)>=date(?)",f.from);
 if(f.to&&validDate(f.to))add("date(c.connection_date)<=date(?)",f.to);
 if(f.ipType==="assigned")clauses.push("EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='')");
 if(f.ipType==="unassigned")clauses.push("NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='') AND NOT EXISTS(SELECT 1 FROM ip_address_allocations a WHERE a.customer_id=c.id AND a.status='allocated')");
 return {sql:" WHERE "+clauses.join(" AND "),values};
}
const baseSql=` FROM customers c
 LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
 LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
 LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
 LEFT JOIN packages p ON p.id=c.package_id`;
const selectSql=`SELECT c.id,c.client_code,c.username,c.name,c.client_type,c.connection_type,c.server_name,c.status,c.connection_date,p.speed_mbps,
 COALESCE((SELECT d.ip_address FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='' ORDER BY d.updated_at DESC,d.id DESC LIMIT 1),(SELECT a.ip_address FROM ip_address_allocations a WHERE a.customer_id=c.id AND a.status='allocated' ORDER BY a.id DESC LIMIT 1),'') AS allocated_ip,
 '' AS division,COALESCE(c.district,'') AS district,COALESCE(c.upazila,'') AS thana,COALESCE(c.address,c.present_address,'') AS address,
 COALESCE(c.mobile_number,c.phone,'') AS mobile,COALESCE(c.email,'') AS email,COALESCE(c.monthly_bill,0) AS monthly_bill,
 z.id AS zone_id,z.name AS zone_name,sz.id AS sub_zone_id,sz.name AS sub_zone_name,b.id AS box_id,b.name AS box_name`;
function toRow(r:any){return [r.client_code||"",r.username||"",r.name||"",r.client_type||"",r.connection_type||"",r.server_name||"",r.box_name||r.zone_name||"",r.status||"",r.connection_date||"",r.speed_mbps??"",r.allocated_ip||"",r.division||"",r.district||"",r.thana||"",r.address||"",r.mobile||"",r.email||"",r.monthly_bill??0];}
// This loader is mounted as a React Router resource route (no UI component) so
// browsers receive the CSV response directly instead of a rendered HTML page.
export async function downloadBtrcClientCsv({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const session=await getAdminSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"btrc.dis.view")||!hasPermission(session,"btrc.dis.export"))throw new Response("Forbidden",{status:403});
 const f=readFilters(new URL(request.url));
 if(!validDate(f.from)||!validDate(f.to))throw new Response("Invalid date filter",{status:400});
 const {sql,values}=whereFor(f);
 // Bounded batches keep large reports below D1's per-query response limits.
 const lines:string[]=[headers.map(csvCell).join(",")];
 const batchSize=250,maxRows=10000;
 for(let offset=0;offset<maxRows;offset+=batchSize){
  const batch=await env.DB.prepare(selectSql+baseSql+sql+" ORDER BY c.id DESC LIMIT ? OFFSET ?").bind(...values,Math.min(batchSize,maxRows-offset),offset).all<any>();
  const records=batch.results||[];
  for(const row of records)lines.push(toRow(row).map(csvCell).join(","));
  if(records.length<batchSize)break;
 }
 return new Response("\uFEFF"+lines.join("\r\n"),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-BTRC-Client-Detail.csv"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getAdminSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"btrc.dis.view"))throw new Response("Forbidden",{status:403});
 const url=new URL(request.url);const f=readFilters(url);
 if(!validDate(f.from)||!validDate(f.to))throw new Response("Invalid date filter",{status:400});
 if(url.searchParams.get("format")==="csv"){
  if(!hasPermission(session,"btrc.dis.export"))throw new Response("Forbidden",{status:403});
  const downloadUrl=new URL("/reports/btrc-client-detail.csv",url);
  downloadUrl.search=url.search;downloadUrl.searchParams.delete("format");
  return Response.redirect(downloadUrl.toString(),302);
 }
 const {sql,values}=whereFor(f);
 const count=await env.DB.prepare("SELECT COUNT(*) AS total"+baseSql+sql).bind(...values).first<{total:number}>();
 const total=Number(count?.total||0),pages=Math.max(1,Math.ceil(total/PAGE_SIZE)),page=Math.min(f.page,pages);
 const [rows,zones,subZones,boxes,servers,types,connections]=await Promise.all([
  env.DB.prepare(selectSql+baseSql+sql+" ORDER BY c.id DESC LIMIT ? OFFSET ?").bind(...values,PAGE_SIZE,(page-1)*PAGE_SIZE).all<any>(),
  env.DB.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all<any>(),
  env.DB.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all<any>(),
  env.DB.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all<any>(),
  env.DB.prepare("SELECT DISTINCT server_name AS name FROM customers WHERE archived_at IS NULL AND server_name IS NOT NULL AND server_name!='' ORDER BY server_name").all<any>(),
  env.DB.prepare("SELECT DISTINCT client_type AS name FROM customers WHERE archived_at IS NULL AND client_type IS NOT NULL AND client_type!='' ORDER BY client_type").all<any>(),
  env.DB.prepare("SELECT DISTINCT connection_type AS name FROM customers WHERE archived_at IS NULL AND connection_type IS NOT NULL AND connection_type!='' ORDER BY connection_type").all<any>()
 ]);

 return {filters:f,rows:(rows.results||[]).map((r:any)=>({...r,cells:toRow(r)})),total,page,pages,pageSize:PAGE_SIZE,zones:zones.results||[],subZones:subZones.results||[],boxes:boxes.results||[],servers:servers.results||[],types:types.results||[],connections:connections.results||[],canExport:hasPermission(session,"btrc.dis.export")};
}
export default function BtrcDetailedClientReport(){
 const d=useLoaderData<typeof loader>();const f=d.filters;
 const params=new URLSearchParams(Object.entries(f).filter(([k,v])=>k!=="page"&&v!=="").map(([k,v])=>[k,String(v)]));
 const csv="/reports/btrc-client-detail.csv?"+params.toString();
 const input:React.CSSProperties={width:"100%",minWidth:0,height:39,padding:"0 9px",border:"1px solid #d4e0e7",borderRadius:8,background:"#fff",color:"#173448"};
 const label:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"#31566a"};
 const select=(name:string,items:any[],value:string,placeholder:string)=> <select name={name} defaultValue={value} style={input}><option value="">{placeholder}</option>{items.map((x:any)=><option key={x.id??x.name} value={x.id??x.name}>{x.name}</option>)}</select>;
 const cell:React.CSSProperties={padding:"9px 10px",borderBottom:"1px solid #e8eef2",fontSize:11,whiteSpace:"nowrap",color:"#263f50"};
 const query=(page:number)=>{const p=new URLSearchParams(params);p.set("page",String(page));return "/reports/btrc-client-detail?"+p.toString();};
 return <main style={{display:"grid",gap:14,color:"#173448"}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}><div><small>JupiterBD ERP / BTRC</small><h1 style={{margin:"5px 0",fontSize:24}}>BTRC Detailed Client Report</h1><small>Filterable subscriber register · server-side pagination</small></div>{d.canExport?<a href={csv} style={{background:"#12344a",color:"#fff",padding:"10px 14px",borderRadius:8,fontWeight:700}}>Export CSV (max 10,000)</a>:null}</header>
  <section style={{background:"#fff",border:"1px solid #dce6ed",borderRadius:12,padding:14}}>
   <form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}>
    <label style={label}>Search<input name="q" defaultValue={f.q} placeholder="Code, PPPoE, name, mobile…" style={input}/></label>
    <label style={label}>User Type{select("clientType",d.types,f.clientType,"All client types")}</label>
    <label style={label}>Connection Type{select("connectionType",d.connections,f.connectionType,"All connections")}</label>
    <label style={label}>Server / POP{select("server",d.servers,f.server,"All servers")}</label>
    <label style={label}>Status<select name="status" defaultValue={f.status} style={input}><option value="">All statuses</option>{["active","inactive","left","blocked"].map(x=><option key={x} value={x}>{x}</option>)}</select></label>
    <label style={label}>Zone{select("zone",d.zones,f.zone,"All zones")}</label>
    <label style={label}>Sub Zone{select("subZone",d.subZones,f.subZone,"All sub zones")}</label>
    <label style={label}>Box{select("box",d.boxes,f.box,"All boxes")}</label>
    <label style={label}>Allocated IP Type<select name="ipType" defaultValue={f.ipType} style={input}><option value="">All</option><option value="assigned">IP assigned</option><option value="unassigned">No IP</option></select></label>
    <label style={label}>Activation From<input type="date" name="from" defaultValue={f.from} style={input}/></label>
    <label style={label}>Activation To<input type="date" name="to" defaultValue={f.to} style={input}/></label>
    <div style={{display:"flex",gap:8,alignItems:"end"}}><button style={{height:39,padding:"0 17px",border:0,borderRadius:8,background:"#087eae",color:"#fff",fontWeight:750,cursor:"pointer"}}>Apply Filters</button><a href="/reports/btrc-client-detail" style={{height:39,display:"grid",placeItems:"center",padding:"0 12px",border:"1px solid #d4e0e7",borderRadius:8}}>Reset</a></div>
   </form>
  </section>
  <section style={{background:"#fff",border:"1px solid #dce6ed",borderRadius:12,padding:12}}>
   <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:10}}><b>{d.total.toLocaleString("en-BD")} matching clients</b><small>Page {d.page} of {d.pages} · {d.pageSize} per page</small></div>
   <div style={{overflow:"auto",maxHeight:650}}><table style={{borderCollapse:"collapse",minWidth:1800,width:"100%"}}><thead style={{position:"sticky",top:0,zIndex:1,background:"#24465d",color:"#fff"}}><tr>{headers.map(h=><th key={h} style={{padding:"10px 9px",fontSize:11,textAlign:"left",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead><tbody>{d.rows.map((r:any)=><tr key={r.id}>{r.cells.map((v:any,i:number)=><td key={i} style={cell}>{v===""||v==null?"—":String(v)}</td>)}</tr>)}{!d.rows.length?<tr><td colSpan={headers.length} style={{padding:24,textAlign:"center"}}>No clients match the selected filters.</td></tr>:null}</tbody></table></div>
   <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginTop:12}}><span style={{fontSize:12,color:"#687d8b"}}>Showing {d.rows.length?((d.page-1)*d.pageSize+1):0}–{Math.min(d.page*d.pageSize,d.total)} of {d.total}</span><div style={{display:"flex",gap:7}}><a href={query(Math.max(1,d.page-1))} aria-disabled={d.page<=1} style={{padding:"7px 11px",border:"1px solid #d4e0e7",borderRadius:7,opacity:d.page<=1?.4:1}}>Previous</a><a href={query(Math.min(d.pages,d.page+1))} aria-disabled={d.page>=d.pages} style={{padding:"7px 11px",border:"1px solid #d4e0e7",borderRadius:7,opacity:d.page>=d.pages?.4:1}}>Next</a></div></div>
  </section>
  <small style={{color:"#718096"}}>Customer Code and PPPoE Username are shown separately. Archived customers are excluded from this current detailed directory; monthly DIS snapshots remain a separate historical report.</small>
 </main>;
}
