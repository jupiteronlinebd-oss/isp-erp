import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData } from "react-router";
import { getAdminSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { generateMonthlyBtrcDisReport } from "../../workers/lib/btrc-dis-monthly";

const HEADERS = ["Sl","Month","Year","Client's Username","Client Type","Client Mobile No.","Client Address","Bandwidth Allocation (Mbps)","Allocated IP","Activation Date","Selling Price BDT (Excluding VAT)"] as const;
type Row = Record<(typeof HEADERS)[number], string | number>;
function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^[\\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"','""') + '"';
}
function validMonth(value: string) { return /^\\d{4}-(0[1-9]|1[0-2])$/.test(value); }
function previousCompleteBangladeshMonth(now = new Date()) {
  const bd = new Date(now.getTime() + 6 * 60 * 60 * 1000);
  const previous = new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth() - 1, 1));
  return `${previous.getUTCFullYear()}-${String(previous.getUTCMonth()+1).padStart(2,"0")}`;
}
export async function action({request,context}:ActionFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getAdminSession(env,request);
  if(!session) throw new Response("Unauthorized",{status:401});
  if(!isSameOrigin(request)) throw new Response("Invalid request origin",{status:403});
  if(!hasPermission(session,"btrc.dis.view") || !hasPermission(session,"btrc.dis.export")) throw new Response("Forbidden",{status:403});
  const form=await request.formData();
  const month=String(form.get("month")||"");
  const allowedMonth=previousCompleteBangladeshMonth();
  if(!validMonth(month) || month!==allowedMonth) throw new Response("Manual test is limited to the previous completed Bangladesh calendar month.",{status:400});
  const result=await generateMonthlyBtrcDisReport(env.DB,month);
  const status=result.created ? "created" : result.reason || "unknown";
  return redirect("/reports/btrc-dis?month="+encodeURIComponent(month)+"&test="+encodeURIComponent(status));
}
function snapshotRows(value: string, month: string): Row[] {
  const parsed = JSON.parse(value) as { rows?: Record<string, unknown>[] };
  const [year, monthNumber] = month.split("-");
  const monthName = ["January","February","March","April","May","June","July","August","September","October","November","December"][Number(monthNumber)-1] || monthNumber;
  return (Array.isArray(parsed.rows) ? parsed.rows : []).map((r, index) => ({
    "Sl": index + 1, "Month": monthName, "Year": year,
    "Client's Username": String(r.client_username || ""), "Client Type": String(r.client_type || ""),
    "Client Mobile No.": String(r.client_mobile || ""), "Client Address": String(r.client_address || ""),
    "Bandwidth Allocation (Mbps)": r.bandwidth_allocation_mbps == null ? "" : Number(r.bandwidth_allocation_mbps),
    "Allocated IP": String(r.allocated_ip || ""),
    "Activation Date": (() => { const value=String(r.activation_date || "").slice(0,10); const match=/^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(value); return match ? `${match[3]}-${match[2]}-${match[1]}` : value; })(),
    "Selling Price BDT (Excluding VAT)": r.selling_price_bdt_excluding_vat == null ? "" : Number(r.selling_price_bdt_excluding_vat)
  }));
}
export async function loader({request,context}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getAdminSession(env,request);
  if(!session) throw new Response("Unauthorized",{status:401});
  if(!hasPermission(session,"btrc.dis.view")) throw new Response("Forbidden",{status:403});
  const url=new URL(request.url);
  const month=(url.searchParams.get("month")||"").trim();
  if(month&&!validMonth(month)) throw new Response("Invalid report month",{status:400});
  const {results:months=[]}=await env.DB.prepare("SELECT report_month,subscriber_count,session_count,generated_at,status FROM btrc_dis_monthly_reports ORDER BY report_month DESC LIMIT 60").all<{report_month:string;subscriber_count:number;session_count:number;generated_at:string;status:string}>();
  if(url.searchParams.get("format")==="csv") {
    if(!hasPermission(session,"btrc.dis.export")) throw new Response("Forbidden",{status:403});
    if(!month) throw new Response("Select a saved monthly report before downloading CSV.",{status:400});
    const snapshot=await env.DB.prepare("SELECT report_json FROM btrc_dis_monthly_reports WHERE report_month=?").bind(month).first<{report_json:string}>();
    if(!snapshot) throw new Response("Monthly BTRC report not found.",{status:404});
    const rows=snapshotRows(snapshot.report_json,month);
    const csv=[HEADERS.map(csvCell).join(","),...rows.map(row=>HEADERS.map(h=>csvCell(row[h])).join(","))].join("\\r\\n");
    return new Response("\\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-BTRC-DIS-'+month+'.csv"',"Cache-Control":"no-store"}});
  }
  let rows:Row[]=[]; let generatedAt:string|null=null; let sessionCount=0;
  if(month) {
    const snapshot=await env.DB.prepare("SELECT report_json,generated_at,session_count FROM btrc_dis_monthly_reports WHERE report_month=?").bind(month).first<{report_json:string;generated_at:string;session_count:number}>();
    if(!snapshot) throw new Response("Monthly BTRC report not found.",{status:404});
    try { rows=snapshotRows(snapshot.report_json,month); } catch { throw new Response("Saved BTRC report data is invalid.",{status:500}); }
    generatedAt=snapshot.generated_at; sessionCount=Number(snapshot.session_count||0);
  }
  return {month,months,rows,generatedAt,sessionCount,headers:[...HEADERS],canExport:hasPermission(session,"btrc.dis.export"),testStatus:url.searchParams.get("test")||""};
}
export default function BtrcDisReport() {
  const d=useLoaderData<typeof loader>();
  const download="/reports/btrc-dis?month="+encodeURIComponent(d.month)+"&format=csv";
  const testMonth=previousCompleteBangladeshMonth();
  return <main style={{maxWidth:1400,margin:"0 auto",padding:20,display:"grid",gap:14,color:"#173047"}}>
    <header style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}>
      <div><small>JupiterBD ERP / BTRC</small><h1 style={{margin:"6px 0"}}>BTRC Monthly DIS Report</h1><small>Automatic monthly snapshot · Excel-compatible CSV · 11 columns</small></div>
      {d.month&&d.canExport?<a href={download} style={primary}>Download CSV</a>:null}
    </header>
    {d.testStatus?<aside style={{padding:12,border:"1px solid #b9dfcf",borderRadius:9,background:"#f0fdf4",fontSize:12,color:"#176044"}}>Test result: {d.testStatus==="created"?"Report generated successfully.":d.testStatus==="already_exists"?"This month already had a saved report; no duplicate was created.":d.testStatus==="no_session_data"?"No qualifying PPPoE session history was found; no empty report was created.":"Test completed: "+d.testStatus} · {testMonth}</aside>:null}
    <section style={panel}>
      <form method="get" style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}>
        <label style={lab}>Saved monthly report<select name="month" defaultValue={d.month} style={field}><option value="">Select month</option>{d.months.map(x=><option key={x.report_month} value={x.report_month}>{x.report_month} · {Number(x.subscriber_count).toLocaleString("en-BD")} clients</option>)}</select></label>
        <button style={primary}>View Report</button>
      </form>
      {d.canExport?<form method="post" style={{marginTop:12,borderTop:"1px solid #e5edf3",paddingTop:12,display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}><input type="hidden" name="month" value={testMonth}/><button type="submit" style={secondary}>Run test for previous month ({testMonth})</button><small>Admin permission required · creates only a real snapshot from existing PPPoE session history · safe to retry</small></form>:null}
      <div style={{marginTop:12,borderTop:"1px solid #e5edf3",paddingTop:10}}>
        <b>Saved reports (up to 60 months)</b>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:8}}>{d.months.map(x=><a key={x.report_month} href={"/reports/btrc-dis?month="+encodeURIComponent(x.report_month)} style={link}>{x.report_month} · {Number(x.subscriber_count).toLocaleString("en-BD")}</a>)}</div>
      </div>
    </section>
    {d.month?<><aside style={{padding:12,border:"1px solid #b9dfcf",borderRadius:9,background:"#f0fdf4",fontSize:12,color:"#176044"}}><b>{d.month}</b> · {d.rows.length.toLocaleString("en-BD")} unique clients · {d.sessionCount.toLocaleString("en-BD")} qualifying PPPoE sessions · generated {d.generatedAt?new Date(d.generatedAt).toLocaleString("en-BD",{timeZone:"Asia/Dhaka"}):"time unavailable"} Bangladesh time. Included clients had at least one recorded PPPoE session overlapping any part of the month.</aside>
    <section style={panel}><div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><b>CSV Preview</b><small>{d.rows.length.toLocaleString("en-BD")} records · 11 columns</small></div><div style={{overflow:"auto",maxHeight:650,marginTop:10}}><table style={{borderCollapse:"collapse",minWidth:1250,width:"100%",fontSize:11}}><thead style={{position:"sticky",top:0,background:"#24465d",color:"#fff"}}><tr>{d.headers.map(h=><th key={h} style={{padding:8,textAlign:"left",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead><tbody>{d.rows.map((r,i)=><tr key={i} style={{background:i%2?"#f8fafc":"#fff"}}>{d.headers.map(h=><td key={h} style={{padding:7,borderBottom:"1px solid #e8edf2",whiteSpace:"nowrap"}}>{r[h]===""?"—":String(r[h])}</td>)}</tr>)}{!d.rows.length?<tr><td colSpan={11} style={{padding:18}}>No qualifying subscribers were recorded for this month.</td></tr>:null}</tbody></table></div></section></>:<section style={panel}>প্রতি মাসের রিপোর্ট স্বয়ংক্রিয়ভাবে তৈরি হলে এখানে সংরক্ষিত মাসের তালিকায় দেখা যাবে। রিপোর্ট খুলে CSV ডাউনলোড করুন।</section>}
    <small style={{color:"#718096"}}>Snapshot retention: 1,825 days (5 years). CSV contains the exact 11 supplied columns. Historical client/package/IP fields use the values available when the monthly snapshot is generated; they are not reconstructed from historical profile changes.</small>
  </main>;
}
const panel:React.CSSProperties={background:"#fff",border:"1px solid #dce5ed",borderRadius:10,padding:13};
const lab:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700};
const field:React.CSSProperties={height:38,padding:"0 9px",border:"1px solid #d4dee7",borderRadius:7,background:"#fff",minWidth:220};
const primary:React.CSSProperties={display:"inline-flex",alignItems:"center",justifyContent:"center",height:37,padding:"0 13px",border:0,borderRadius:7,background:"#087f83",color:"#fff",fontWeight:700,textDecoration:"none",cursor:"pointer"};
const secondary:React.CSSProperties={...primary,background:"#24465d"};
const link:React.CSSProperties={display:"inline-flex",alignItems:"center",justifyContent:"center",height:32,padding:"0 9px",border:"1px solid #d4dee7",borderRadius:7,background:"#fff",color:"#24465d",fontWeight:650,textDecoration:"none",cursor:"pointer"};
