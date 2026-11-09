import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getAdminSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const HEADERS = ["client_type","connection_type","client_username","bandwidth_distribution_point","connectivity_type","activation_date","bandwidth_allocation","allocated_ip","division","district","thana","address","client_mobile","client_email","selling_price_bdt_excluding_vat"] as const;
type Row = Record<(typeof HEADERS)[number], string | number | null>;
function cell(v:unknown){let s=String(v??"");if(/^[\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
function dateValue(v:unknown):string|null{if(v==null||v==="")return null;const s=String(v).trim();if(/^\d{4}-\d{2}-\d{2}/.test(s))return s.slice(0,10);return s;}
function validMonth(v:string){return /^\d{4}-(0[1-9]|1[0-2])$/.test(v);}
function parseSnapshot(value:string):Row[]{try{const parsed=JSON.parse(value) as {rows?:unknown};if(!Array.isArray(parsed.rows))return [];return parsed.rows.map((item)=>{const r=(item&&typeof item==="object"?item:{}) as Record<string,unknown>;return Object.fromEntries(HEADERS.map(h=>[h,(r[h]??"") as string|number|null])) as Row;});}catch{return [];}}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getAdminSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"btrc.dis.view"))throw new Response("Forbidden",{status:403});
 const u=new URL(request.url),clientType=(u.searchParams.get("client_type")||"").slice(0,40),district=(u.searchParams.get("district")||"").slice(0,100),thana=(u.searchParams.get("thana")||"").slice(0,100),q=(u.searchParams.get("q")||"").trim().slice(0,100),missing=u.searchParams.get("missing")==="1";
 const requestedMonth=(u.searchParams.get("month")||"").trim();
 if(requestedMonth&&!validMonth(requestedMonth))throw new Response("Invalid report month",{status:400});
 const {results:monthRecords=[]}=await env.DB.prepare("SELECT report_month,subscriber_count,session_count,generated_at,status FROM btrc_dis_monthly_reports ORDER BY report_month DESC LIMIT 36").all<{report_month:string;subscriber_count:number;session_count:number;generated_at:string;status:string}>();
 let rows:Row[]=[];
 let sourceLabel="Current ERP customer records";
 let generatedAt:string|null=null;
 let sessionCount=0;
 if(requestedMonth){
   const snapshot=await env.DB.prepare("SELECT report_month,subscriber_count,session_count,generated_at,report_json,status FROM btrc_dis_monthly_reports WHERE report_month=?").bind(requestedMonth).first<{report_month:string;subscriber_count:number;session_count:number;generated_at:string;report_json:string;status:string}>();
   if(!snapshot)throw new Response("Monthly DIS snapshot not found",{status:404});
   rows=parseSnapshot(snapshot.report_json);
   sourceLabel="Saved PPPoE session-overlap snapshot · "+snapshot.report_month;
   generatedAt=snapshot.generated_at;
   sessionCount=Number(snapshot.session_count||0);
   if(clientType)rows=rows.filter(r=>String(r.client_type||"")===clientType);
   if(district)rows=rows.filter(r=>String(r.district||"")===district);
   if(thana)rows=rows.filter(r=>String(r.thana||"")===thana);
   if(q){const needle=q.toLocaleLowerCase();rows=rows.filter(r=>[r.client_username,r.client_mobile,r.client_email,r.address].some(v=>String(v||"").toLocaleLowerCase().includes(needle)));}
   if(missing)rows=rows.filter(r=>HEADERS.some(h=>r[h]==null||String(r[h]).trim()===""));
 }else{
   const clauses=["c.archived_at IS NULL"],args:(string|number)[]=[];
   if(clientType){clauses.push("COALESCE(c.client_type,'')=?");args.push(clientType);}
   if(district){clauses.push("COALESCE(c.district,'')=?");args.push(district);}
   if(thana){clauses.push("COALESCE(c.upazila,'')=?");args.push(thana);}
   if(q){clauses.push("(c.name LIKE ? OR c.username LIKE ? OR c.phone LIKE ? OR c.mobile_number LIKE ? OR CAST(c.id AS TEXT)=?)");const x="%"+q+"%";args.push(x,x,x,x,q);}
   if(missing)clauses.push("(COALESCE(c.client_type,'')='' OR COALESCE(c.connection_type,'')='' OR COALESCE(c.username,'')='' OR c.connection_date IS NULL OR COALESCE(c.district,'')='' OR COALESCE(c.upazila,'')='' OR COALESCE(c.address,c.present_address,'')='' OR COALESCE(c.phone,c.mobile_number,'')='')");
   const sql="SELECT COALESCE(c.client_type,'') client_type,COALESCE(c.connection_type,'') connection_type,COALESCE(c.username,'') client_username,COALESCE(c.server_name,'') bandwidth_distribution_point,'' connectivity_type,c.connection_date activation_date,p.speed_mbps bandwidth_allocation,"+
    "COALESCE((SELECT d.ip_address FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='' ORDER BY d.updated_at DESC,d.id DESC LIMIT 1),(SELECT a.ip_address FROM ip_address_allocations a WHERE a.customer_id=c.id AND a.status='allocated' ORDER BY a.id DESC LIMIT 1),'') allocated_ip,"+
    "'' division,COALESCE(c.district,'') district,COALESCE(c.upazila,'') thana,COALESCE(c.address,c.present_address,'') address,COALESCE(c.mobile_number,c.phone,'') client_mobile,COALESCE(c.email,'') client_email,c.monthly_bill selling_price_bdt_excluding_vat "+
    "FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE "+clauses.join(" AND ")+" ORDER BY c.id LIMIT 5000";
   const {results=[]}=await env.DB.prepare(sql).bind(...args).all<Record<string,unknown>>();
   rows=results.map(r=>({client_type:String(r.client_type||""),connection_type:String(r.connection_type||""),client_username:String(r.client_username||""),bandwidth_distribution_point:String(r.bandwidth_distribution_point||""),connectivity_type:"",activation_date:dateValue(r.activation_date),bandwidth_allocation:r.bandwidth_allocation==null?null:Number(r.bandwidth_allocation),allocated_ip:String(r.allocated_ip||""),division:"",district:String(r.district||""),thana:String(r.thana||""),address:String(r.address||""),client_mobile:String(r.client_mobile||""),client_email:String(r.client_email||""),selling_price_bdt_excluding_vat:r.selling_price_bdt_excluding_vat==null?null:Number(r.selling_price_bdt_excluding_vat)}));
 }
 const counts=new Map<string,number>();for(const r of rows){const ip=String(r.allocated_ip||"").trim();if(ip)counts.set(ip,(counts.get(ip)||0)+1);}
 const duplicateIps=[...counts].filter(([,n])=>n>1).map(([ip])=>ip);
 const missingRows=rows.filter(r=>HEADERS.some(h=>r[h]==null||String(r[h]).trim()==="")).length;
 const invalidDates=rows.filter(r=>r.activation_date&&!/^\d{4}-\d{2}-\d{2}$/.test(String(r.activation_date))).length;
 if(u.searchParams.get("format")==="csv"){
   if(!hasPermission(session,"btrc.dis.export"))throw new Response("Forbidden",{status:403});
   const csv=[HEADERS.map(cell).join(","),...rows.map(r=>HEADERS.map(h=>cell(r[h])).join(","))].join("\r\n");
   const suffix=requestedMonth?"-"+requestedMonth:"";
   return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-BTRC-DIS'+suffix+'.csv"',"Cache-Control":"no-store"}});
 }
 const {results:opts=[]}=await env.DB.prepare("SELECT DISTINCT district,upazila FROM customers WHERE archived_at IS NULL ORDER BY district,upazila").all<{district:string|null;upazila:string|null}>();
 return {rows,headers:[...HEADERS],clientType,district,thana,q,missing,month:requestedMonth,months:monthRecords.map(x=>({month:x.report_month,subscribers:x.subscriber_count,sessions:x.session_count,generatedAt:x.generated_at,status:x.status})),sourceLabel,generatedAt,sessionCount,districts:[...new Set(opts.map(x=>x.district).filter((x):x is string=>!!x))],thanas:[...new Set(opts.filter(x=>!district||x.district===district).map(x=>x.upazila).filter((x):x is string=>!!x))],stats:{total:rows.length,missing:missingRows,duplicateIps:duplicateIps.length,invalidDates},duplicateIps};
}
export default function BtrcDisReport(){
 const d=useLoaderData<typeof loader>();
 const params=new URLSearchParams();if(d.month)params.set("month",d.month);if(d.clientType)params.set("client_type",d.clientType);if(d.district)params.set("district",d.district);if(d.thana)params.set("thana",d.thana);if(d.q)params.set("q",d.q);if(d.missing)params.set("missing","1");params.set("format","csv");
 return <main style={{maxWidth:1500,margin:"0 auto",padding:20,display:"grid",gap:14,color:"#173047"}}>
 <header style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"center",flexWrap:"wrap"}}><div><small>JupiterBD ERP / Reports / BTRC & Compliance</small><h1 style={{margin:"6px 0"}}>BTRC DIS Subscriber Report</h1><small>{d.month?"Saved monthly snapshot · "+d.month:"Current ERP data preview"} · exact 15 columns</small></div><div style={{display:"flex",gap:8,flexWrap:"wrap"}}><a href="/modules/reports" style={link}>All Reports</a><a href={"/reports/btrc-dis?"+params.toString()} style={primary}>Download CSV</a><button onClick={()=>window.print()} style={link}>Print</button></div></header>
 <section style={panel}><form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:10,alignItems:"end"}}><label style={lab}>Monthly DIS Snapshot<select name="month" defaultValue={d.month} style={field}><option value="">Current ERP data (live)</option>{d.months.map(x=><option key={x.month} value={x.month}>{x.month} · {Number(x.subscribers).toLocaleString("en-BD")} subscribers</option>)}</select></label><label style={lab}>Search<input name="q" defaultValue={d.q} placeholder="PPPoE / Mobile / Email" style={field}/></label><label style={lab}>Client Type<select name="client_type" defaultValue={d.clientType} style={field}><option value="">All</option><option>Home</option><option>Corporate</option></select></label><label style={lab}>District<select name="district" defaultValue={d.district} style={field}><option value="">All</option>{d.districts.map(x=><option key={x}>{x}</option>)}</select></label><label style={lab}>Thana / Upazila<select name="thana" defaultValue={d.thana} style={field}><option value="">All</option>{d.thanas.map(x=><option key={x}>{x}</option>)}</select></label><label style={{...lab,display:"flex",gap:6,alignItems:"center"}}><input type="checkbox" name="missing" value="1" defaultChecked={d.missing}/> Missing fields only</label><button style={primary}>Load Report</button><a href="/reports/btrc-dis" style={link}>Reset</a></form>
 {d.months.length>0&&<div style={{marginTop:12,paddingTop:10,borderTop:"1px solid #e5edf3",fontSize:12,color:"#64748b"}}><b>Saved reports:</b> {d.months.map(x=><a key={x.month} href={"/reports/btrc-dis?month="+encodeURIComponent(x.month)} style={{display:"inline-block",margin:"4px 8px 0 0",color:"#087f83",fontWeight:700}}>{x.month} ({Number(x.subscribers).toLocaleString("en-BD")})</a>)}</div>}</section>
 {d.month&&<aside style={{padding:12,border:"1px solid #b9dfcf",borderRadius:9,background:"#f0fdf4",fontSize:12,color:"#176044"}}><b>Monthly snapshot:</b> {d.month} · {d.stats.total.toLocaleString("en-BD")} unique subscribers · {d.sessionCount.toLocaleString("en-BD")} PPPoE sessions · generated {d.generatedAt?new Date(d.generatedAt).toLocaleString("en-BD",{timeZone:"Asia/Dhaka"}):"time unavailable"} Bangladesh time. Subscribers are included if a recorded PPPoE session overlapped any part of the month; reconnect sessions are counted separately.</aside>}
 <aside style={{padding:12,border:"1px solid #f0d28a",borderRadius:9,background:"#fffbeb",fontSize:12,color:"#805500"}}><b>Mapping note:</b> The original 15 column names and order are preserved. Division and Connectivity Type are blank because no confirmed ERP source mapping exists yet. This export is a preparation dataset, not confirmation of BTRC filing compliance.</aside>
 <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:9}}>{[["Subscribers",d.stats.total],["Rows with Missing Fields",d.stats.missing],["Duplicate IPs",d.stats.duplicateIps],["Invalid Activation Dates",d.stats.invalidDates]].map(([k,v])=><article key={String(k)} style={panel}><small>{k}</small><strong style={{display:"block",fontSize:24,marginTop:5}}>{Number(v).toLocaleString("en-BD")}</strong></article>)}</section>
 <section style={panel}><div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><b>Report Preview</b><small>{d.rows.length.toLocaleString("en-BD")} records · 15 columns · {d.sourceLabel}</small></div><div style={{overflow:"auto",maxHeight:620,marginTop:10}}><table style={{borderCollapse:"collapse",minWidth:1900,width:"100%",fontSize:11}}><thead style={{position:"sticky",top:0,background:"#24465d",color:"#fff"}}><tr>{d.headers.map(h=><th key={h} style={{padding:8,textAlign:"left",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead><tbody>{d.rows.map((r,i)=><tr key={i} style={{background:i%2?"#f8fafc":"#fff"}}>{d.headers.map(h=>{const v=r[h as keyof Row],dup=h==="allocated_ip"&&d.duplicateIps.includes(String(v));return <td key={h} style={{padding:7,borderBottom:"1px solid #e8edf2",whiteSpace:"nowrap",color:dup?"#b42318":"#334155",fontWeight:dup?700:400}}>{v==null||v===""?<span style={{color:"#b7791f"}}>MISSING</span>:String(v)}</td>})}</tr>)}{!d.rows.length&&<tr><td colSpan={15} style={{padding:18}}>No subscriber records found for this selection.</td></tr>}</tbody></table></div></section>
 <small style={{color:"#718096"}}>Data source: {d.sourceLabel}. Historical snapshot uses the subscriber's current profile/package/IP values captured at snapshot-generation time, not a reconstructed historical profile.</small>
 </main>;
}
const panel:React.CSSProperties={background:"#fff",border:"1px solid #dce5ed",borderRadius:10,padding:13};
const lab:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700};
const field:React.CSSProperties={height:38,padding:"0 9px",border:"1px solid #d4dee7",borderRadius:7,background:"#fff",minWidth:0};
const primary:React.CSSProperties={display:"inline-flex",alignItems:"center",justifyContent:"center",height:37,padding:"0 13px",border:0,borderRadius:7,background:"#087f83",color:"#fff",fontWeight:700,textDecoration:"none",cursor:"pointer"};
const link:React.CSSProperties={display:"inline-flex",alignItems:"center",justifyContent:"center",height:35,padding:"0 11px",border:"1px solid #d4dee7",borderRadius:7,background:"#fff",color:"#24465d",fontWeight:650,textDecoration:"none",cursor:"pointer"};
