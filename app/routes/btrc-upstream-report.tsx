import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import {useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import { getAdminSession, getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

import {installationTenant} from "../lib/installation-identity.server";
import {csvCell} from "../lib/btrc-client-report-data";

const HEADERS = ["operator_type","operator_name","bandwidth_allocation","unit_price","bw_distribution_point","activation_date","from_date","to_date","buying_price"] as const;
type UpstreamRow = {id:number;operator_type:string;operator_name:string;bandwidth_allocation:number;unit_price:number;bw_distribution_point:string;activation_date:string;from_date:string;to_date:string;buying_price:number;report_month:string;created_at:string;updated_at:string;source_file:string|null};
const validMonth=(v:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
function parseCsv(text:string){
 const rows:string[][]=[];let row:string[]=[],cell="",quoted=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}else if(c==='"')quoted=true;else if(c===","){row.push(cell.trim());cell="";}else if(c==="\n"||c==="\r"){if(c==="\r"&&text[i+1]==="\n")i++;row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);row=[];cell="";}else cell+=c;}
 row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);return rows;
}
function normalizeDate(v:string){const s=v.trim();if(validDate(s))return s;const m=/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(s);if(m)return m[3]+"-"+m[1].padStart(2,"0")+"-"+m[2].padStart(2,"0");return s;}
function validate(r:Record<string,string>){const month=r.report_month;const nums=["bandwidth_allocation","unit_price","buying_price"].map(k=>Number(r[k]));if(!r.operator_type||!r.operator_name||!r.bw_distribution_point||!validMonth(month)||!validDate(r.activation_date)||!validDate(r.from_date)||!validDate(r.to_date)||Date.parse(r.to_date)<Date.parse(r.from_date)||nums.some(n=>!Number.isFinite(n)||n<0))return false;return true;}
// The legacy table has no status column. Reserve an internal source marker
// only for deactivated rows; preserve original source metadata in the marker.
// Never physically delete a purchase or overwrite its original price/date fields.
const INACTIVE_PREFIX="erp:btrc:inactive:v1:";
const activeSql="substr(COALESCE(source_file,''),1,?)<>?";
const activeArgs=[INACTIVE_PREFIX.length,INACTIVE_PREFIX];
const scopeSql="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
function inactiveSource(row:UpstreamRow,actor:number,reason:"edit"|"delete"){
 return INACTIVE_PREFIX+JSON.stringify({source_file:row.source_file,actor,reason,at:new Date().toISOString(),nonce:crypto.randomUUID()});
}
function formRecord(form:FormData){
 const r=Object.fromEntries(HEADERS.map(k=>[k,String(form.get(k)??"").trim()])) as Record<string,string>;
 r.report_month=String(form.get("report_month")??"").trim();
 for(const k of ["activation_date","from_date","to_date"])r[k]=normalizeDate(r[k]);
 if(!r.from_date&&validMonth(r.report_month))r.from_date=r.report_month+"-01";
 if(!r.to_date&&validMonth(r.report_month)){const [y,m]=r.report_month.split("-").map(Number);r.to_date=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);}
 if(!form.has("manual_override"))r.buying_price=String(Math.round(Number(r.bandwidth_allocation)*Number(r.unit_price)*100)/100);
 return r;
}
function recordValues(r:Record<string,string>){
 return HEADERS.map(k=>["bandwidth_allocation","unit_price","buying_price"].includes(k)?Number(r[k]):r[k]);
}
async function auth(request:Request,context:any,permission:string,strictRead=false){const env=context.cloudflare.env as AuthEnv;const session=strictRead ? await getStaffSession(env,request,false,{throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); }) : await getAdminSession(env,request);if(!session)throw new Response("Unauthorized",{status:401});if(!hasPermission(session,permission))throw new Response("Forbidden",{status:403});const tenant=await installationTenant(env);
 if(!["admin","super_admin"].includes(session.role))throw new Response("Installation-wide report requires administrator scope",{status:403});
 if(!await env.DB.prepare("SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?").bind(tenant).first())throw new Response("Installation identity unavailable",{status:403});
 return {env,session,tenant};}
export async function action({request,context}:ActionFunctionArgs){
 const {env,session,tenant}=await auth(request,context,"btrc.upstream.manage");if(!isSameOrigin(request))throw new Response("Invalid request origin",{status:403});const form=await request.formData();const intent=String(form.get("intent")||"");
 if(intent==="edit"||intent==="delete"){
  if(!hasPermission(session,"btrc.upstream.view"))throw new Response("Forbidden",{status:403});
  const id=Number(form.get("id"));
  if(!Number.isSafeInteger(id)||id<=0||form.get("confirmed")!=="yes")return {ok:false,message:"Confirm the selected record."};
  const old=await env.DB.prepare("SELECT * FROM btrc_upstream_records WHERE id=? AND "+scopeSql+" AND "+activeSql).bind(id,tenant,...activeArgs).first<UpstreamRow>();
  if(!old||String(form.get("revision")??"")!==old.updated_at)return {ok:false,message:"Record changed or is inactive. Reload and try again."};
  const replacement=intent==="edit"?formRecord(form):null;
  if(replacement&&(!validate(replacement)||["bandwidth_allocation","unit_price","buying_price"].some(k=>replacement[k]==="")))return {ok:false,message:"Check the purchase fields and dates."};
  const marker=inactiveSource(old,session.staffId,intent);
  const deactivate=env.DB.prepare("UPDATE btrc_upstream_records SET source_file=?,updated_at=? WHERE id=? AND updated_at=? AND "+scopeSql+" AND "+activeSql)
   .bind(marker,new Date().toISOString(),id,old.updated_at,tenant,...activeArgs);
  // D1 batch is transactional. The nonce fences replacement and audit to this
  // exact successful deactivation, even under concurrent/replayed requests.
  const fence="EXISTS(SELECT 1 FROM btrc_upstream_records WHERE id=? AND source_file=?) AND "+scopeSql;
  const statements=[deactivate];
  if(replacement)statements.push(env.DB.prepare("INSERT INTO btrc_upstream_records ("+HEADERS.join(",")+",report_month,created_by,source_file) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE "+fence)
   .bind(...recordValues(replacement),replacement.report_month,session.staffId,old.source_file,id,marker,tenant));
  statements.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,?,?,?,?,?,? WHERE "+fence)
   .bind(session.staffId,"btrc.upstream."+intent,"btrc","upstream_record",String(id),JSON.stringify(old),JSON.stringify({tenant_id:tenant,status:"inactive",replacement}),id,marker,tenant));
  const results=await env.DB.batch(statements);
  if(!results[0]?.meta.changes)return {ok:false,message:"Record changed or is inactive. Reload and try again."};
  return {ok:true,message:intent==="edit"?"Record updated; original retained in history.":"Record marked inactive; original retained in history."};
 }
 if(intent==="add"){
  const r=formRecord(form);
  if(!validate(r)||["bandwidth_allocation","unit_price","buying_price"].some(k=>r[k]===""))return {ok:false,message:"তথ্য যাচাই করুন: তারিখ, মাস, অপারেটর এবং সংখ্যার মান সঠিক হতে হবে।"};
  const saved=await env.DB.prepare("INSERT INTO btrc_upstream_records ("+HEADERS.join(",")+",report_month,created_by) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE "+scopeSql).bind(...recordValues(r),r.report_month,session.staffId,tenant).run();
  return saved.meta.changes?{ok:true,message:"Upstream record সংরক্ষণ হয়েছে।"}:{ok:false,message:"Installation identity unavailable."};
 }
 if(intent==="import"){
  const reportMonth=String(form.get("report_month")||"").trim();const raw=String(form.get("csv")||"").replace(/^\uFEFF/,"");
  if(!validMonth(reportMonth))return {ok:false,message:"সঠিক Report Month নির্বাচন করুন।"};
  const rows=parseCsv(raw);if(rows.length<2)return {ok:false,message:"Header সহ অন্তত একটি CSV data row দিন।"};
  const header=rows[0].map(x=>x.toLowerCase());const idx=HEADERS.map(h=>header.indexOf(h));if(idx.some(i=>i<0))return {ok:false,message:"CSV header নমুনা ফাইলের ৯টি field name-এর সঙ্গে মিলছে না।"};
  const data=rows.slice(1);if(data.length>2000)return {ok:false,message:"একবারে সর্বোচ্চ ২,০০০টি row import করা যাবে।"};
  const stmts=[];let bad=0;
  for(const row of data){const r:Record<string,string>={};HEADERS.forEach((h,i)=>r[h]=row[idx[i]]||"");r.activation_date=normalizeDate(r.activation_date);r.from_date=normalizeDate(r.from_date);r.to_date=normalizeDate(r.to_date);r.report_month=reportMonth;if(!validate(r)){bad++;continue;}stmts.push(env.DB.prepare("INSERT INTO btrc_upstream_records (operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_by) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)").bind(r.operator_type,r.operator_name,Number(r.bandwidth_allocation),Number(r.unit_price),r.bw_distribution_point,r.activation_date,r.from_date,r.to_date,Number(r.buying_price),reportMonth,session.staffId,tenant));}
  if(stmts.length)await env.DB.batch(stmts);
  return {ok:bad===0,message:stmts.length+"টি row import হয়েছে; "+bad+"টি invalid row বাদ গেছে।"};
 }
 return {ok:false,message:"Unknown action."};
}
export async function loader({request,context}:LoaderFunctionArgs){
 const {env,session,tenant}=await auth(request,context,"btrc.upstream.view",true);const url=new URL(request.url);const month=(url.searchParams.get("month")||new Date().toISOString().slice(0,7)).trim();if(!validMonth(month))throw new Response("Invalid report month",{status:400});
 const period=url.searchParams.get("period")||"monthly";
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 let range="report_month=?",values:unknown[]=[month];
 if(period==="yearly"){range="substr(report_month,1,4)=?";values=[month.slice(0,4)];}
 else if(period==="lifetime"){range="1=1";values=[];}
 else if(period==="custom"){if(!validDate(from)||!validDate(to)||from>to)throw new Response("Invalid report date range",{status:400});range="from_date<=? AND to_date>=?";values=[to,from];}
 else if(period!=="monthly")throw new Response("Invalid period",{status:400});
 const scope="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
 const history=url.searchParams.get("history")==="inactive";
 const where=" WHERE "+scope+" AND "+(history?"NOT ("+activeSql+")":activeSql)+" AND "+range;
 const bindings=[tenant,...activeArgs,...values];
 const query=new URLSearchParams({month,period,from,to,history:history?"inactive":"active",format:"csv"}).toString();
 if(url.searchParams.get("format")==="csv"){if(!hasPermission(session,"btrc.upstream.export"))throw new Response("Forbidden",{status:403});const result=await env.DB.prepare("SELECT operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price FROM btrc_upstream_records"+where+" ORDER BY report_month,operator_name,id").bind(...bindings).all<any>();const csv=[HEADERS.join(","),...(result.results||[]).map(r=>HEADERS.map(h=>csvCell(r[h])).join(","))].join("\r\n");return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="BTRC-Upstream-'+month+'.csv"',"Cache-Control":"no-store"}});}
 const [rows,months,summary]=await Promise.all([
  env.DB.prepare("SELECT * FROM btrc_upstream_records"+where+" ORDER BY report_month,operator_name,id LIMIT 2000").bind(...bindings).all<UpstreamRow>(),
  env.DB.prepare("SELECT report_month,COUNT(*) AS total FROM btrc_upstream_records WHERE "+scope+" GROUP BY report_month ORDER BY report_month DESC LIMIT 60").bind(tenant).all<any>(),
  env.DB.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(bandwidth_allocation),0) AS bandwidth,COALESCE(SUM(buying_price),0) AS buying FROM btrc_upstream_records"+where).bind(...bindings).first<any>()
 ]);
 return {month,period,from,to,history,query,rows:rows.results||[],months:months.results||[],summary:summary||{total:0,bandwidth:0,buying:0},canManage:hasPermission(session,"btrc.upstream.manage"),canExport:hasPermission(session,"btrc.upstream.export")};
}
export default function BtrcUpstreamReport(){
 const {t}=useUiLanguage();
 const d=useLoaderData<typeof loader>();const result=useActionData<typeof action>();const navigation=useNavigation();const busy=navigation.state!=="idle";const [editing,setEditing]=useState<number|null>(null);const editRow=d.history?undefined:d.rows.find(row=>row.id===editing);
 const displayResultMessage=(message:string)=>{
  const imported=/^(\d+)টি row import হয়েছে; (\d+)টি invalid row বাদ গেছে।$/.exec(message);
  return imported?(`${imported[1]} ${t("rows imported")} · ${imported[2]} ${t("invalid rows skipped")}`):t(message);
 };const panel:React.CSSProperties={background:"var(--bg-surface,var(--surface,Canvas))",border:"1px solid var(--erp-border,GrayText)",borderRadius:12,padding:14};const input:React.CSSProperties={width:"100%",minWidth:0,boxSizing:"border-box",background:"var(--bg-surface,var(--surface,Canvas))",color:"inherit",height:38,padding:"0 9px",border:"1px solid var(--erp-border,GrayText)",borderRadius:7};const label:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"var(--color-text-main,inherit)"};const btn:React.CSSProperties={height:38,padding:"0 14px",border:0,borderRadius:7,background:"var(--color-primary,var(--erp-primary,ButtonFace))",color:"var(--color-on-primary,var(--erp-button-text,ButtonText))",fontWeight:700,cursor:"pointer"};
 return <main style={{display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:14,minWidth:0,color:"var(--color-text-main,inherit)"}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}><div><small>{t("BTRC Report")}</small><h1 style={{margin:"5px 0",fontSize:24}}>{t("BTRC Monthly DIS – Upstream Report")}</h1><small>{t("IIG / upstream bandwidth purchase records")}</small></div>{d.canExport?<a href={"/reports/btrc-upstream?"+d.query} style={{...btn,display:"inline-flex",alignItems:"center",textDecoration:"none"}}>{t("Export CSV")}</a>:null}</header>
  {result?.message?<div role="status" style={{padding:11,borderRadius:8,background:"var(--bg-surface,var(--surface,Canvas))",color:"inherit",border:"1px solid var(--erp-border,GrayText)"}}>{displayResultMessage(result.message)}</div>:null}
  <section style={panel}><Form method="get" style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}><label style={label}>{t("Report Month")}<input type="month" name="month" defaultValue={d.month} style={input}/></label><label style={label}>{t("Period")}<select name="period" defaultValue={d.period} style={input}><option value="monthly">{t("Monthly")}</option><option value="yearly">{t("Yearly")}</option><option value="custom">{t("Custom Date Range")}</option><option value="lifetime">{t("Lifetime")}</option></select></label><label style={label}>{t("From Date")}<input name="from" type="date" defaultValue={d.from} style={input}/></label><label style={label}>{t("To Date")}<input name="to" type="date" defaultValue={d.to} style={input}/></label><label style={label}>{t("Record Status")}<select name="history" defaultValue={d.history?"inactive":"active"} style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive History")}</option></select></label><button style={btn}>{t("View Report")}</button></Form><div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:12}}>{d.months.map(m=><a key={m.report_month} href={"/reports/btrc-upstream?month="+m.report_month} style={{padding:"6px 9px",border:"1px solid var(--erp-border,GrayText)",borderRadius:7,fontSize:12}}>{m.report_month} · {m.total}</a>)}</div></section>
  <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:10}}><div style={panel}><small>{t("Records")}</small><h2 style={{margin:4}}>{Number(d.summary.total).toLocaleString("en-BD")}</h2></div><div style={panel}><small>{t("Total Bandwidth (Mbps)")}</small><h2 style={{margin:4}}>{Number(d.summary.bandwidth).toLocaleString("en-BD")}</h2></div><div style={panel}><small>{t("Total Buying Price (BDT)")}</small><h2 style={{margin:4}}>৳{Number(d.summary.buying).toLocaleString("en-BD")}</h2></div></section>
  {d.canManage?<section style={panel}><h2 style={{fontSize:16,margin:"0 0 12px"}}>{t(editRow?"Edit Upstream Record":"Add Upstream Record")}</h2><Form key={editRow?editRow.id+":"+editRow.updated_at:"add"} method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><input type="hidden" name="intent" value={editRow?"edit":"add"}/>{editRow&&<><input type="hidden" name="id" value={editRow.id}/><input type="hidden" name="revision" value={editRow.updated_at}/><input type="hidden" name="confirmed" value="yes"/></>}<label style={label}>{t("Report Month")}<input type="month" name="report_month" defaultValue={editRow?.report_month??d.month} required style={input}/></label><label style={label}>{t("Operator Type")}<input name="operator_type" defaultValue={editRow?.operator_type} required style={input}/></label><label style={label}>{t("Operator Name")}<input name="operator_name" defaultValue={editRow?.operator_name} required style={input}/></label><label style={label}>{t("Bandwidth Allocation (Mbps)")}<input type="number" min="0" step="0.01" name="bandwidth_allocation" defaultValue={editRow?.bandwidth_allocation} required style={input}/></label><label style={label}>{t("Unit Price")}<input type="number" min="0" step="0.01" name="unit_price" defaultValue={editRow?.unit_price} required style={input}/></label><label style={label}>{t("Bandwidth Distribution Point")}<input name="bw_distribution_point" defaultValue={editRow?.bw_distribution_point} required style={input}/></label><label style={label}>{t("Activation Date")}<input type="date" name="activation_date" defaultValue={editRow?.activation_date} required style={input}/></label><label style={label}>{t("From Date")}<input type="date" name="from_date" defaultValue={editRow?.from_date} style={input}/></label><label style={label}>{t("To Date")}<input type="date" name="to_date" defaultValue={editRow?.to_date} style={input}/></label><label style={label}>{t("Buying Price (BDT)")}<input type="number" min="0" step="0.01" name="buying_price" defaultValue={editRow?.buying_price} style={input}/><span><input type="checkbox" name="manual_override" defaultChecked={!!editRow}/> {t("Manual Override")}</span></label><div style={{display:"flex",alignItems:"end"}}><button disabled={busy} style={btn}>{t(busy?"Processing…":"Save Record")}</button>{editRow&&<button type="button" style={btn} onClick={()=>setEditing(null)}>{t("Cancel")}</button>}</div></Form></section>:null}
  {d.canManage?<section style={panel}><h2 style={{fontSize:16,margin:"0 0 8px"}}>{t("Bulk Import (Excel-compatible CSV)")}</h2><p style={{fontSize:12,color:"var(--color-text-main,inherit)"}}>{t("Open the Excel workbook, use Save As → CSV UTF-8, then paste the CSV content below. The header must match the nine field names in the sample workbook.")}</p><Form method="post" style={{display:"grid",gap:9}}><input type="hidden" name="intent" value="import"/><input type="hidden" name="report_month" value={d.month}/><textarea name="csv" required rows={5} placeholder="operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price" style={{...input,height:"auto",padding:10,fontFamily:"monospace",fontSize:11}}/><button disabled={busy} style={{...btn,justifySelf:"start"}}>{t("Import CSV Rows")}</button></Form></section>:null}
  <section style={panel}><div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><b>{d.month} · Upstream Records</b><small>{t("Showing")} {d.rows.length} {t("rows (max 2,000)")}</small></div><div style={{overflow:"auto",maxHeight:620,marginTop:10}}><table style={{borderCollapse:"collapse",minWidth:1150,width:"100%",fontSize:11}}><thead style={{position:"sticky",top:0,background:"var(--bg-surface,var(--surface,Canvas))",color:"var(--color-text-main,inherit)"}}><tr>{HEADERS.map(h=><th key={h} style={{padding:9,textAlign:"left",whiteSpace:"nowrap"}}>{t(({operator_type:"Operator Type",operator_name:"Operator Name",bandwidth_allocation:"Bandwidth Allocation",unit_price:"Unit Price",bw_distribution_point:"Bandwidth Distribution Point",activation_date:"Activation Date",from_date:"From Date",to_date:"To Date",buying_price:"Buying Price"} as Record<string,string>)[h]||h)}</th>)}{d.canManage&&!d.history&&<th>{t("Actions")}</th>}</tr></thead><tbody>{d.rows.map(r=><tr key={r.id}>{HEADERS.map(h=><td key={h} style={{padding:8,borderBottom:"1px solid var(--erp-border,GrayText)",whiteSpace:"nowrap"}}>{String(r[h]??"")}</td>)}{d.canManage&&!d.history&&<td style={{padding:8,whiteSpace:"nowrap"}}><div style={{display:"flex",gap:6}}><button type="button" style={btn} disabled={busy} onClick={()=>setEditing(r.id)}>{t("Edit")}</button><Form method="post" onSubmit={event=>{if(!window.confirm(t("Mark this record inactive? Original purchase history will be preserved.")))event.preventDefault();}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={r.id}/><input type="hidden" name="revision" value={r.updated_at}/><input type="hidden" name="confirmed" value="yes"/><button disabled={busy} style={btn}>{t("Delete")}</button></Form></div></td>}</tr>)}{!d.rows.length?<tr><td colSpan={d.canManage&&!d.history?10:9} style={{padding:20,textAlign:"center"}}>{t("No upstream records for this month. Add a record or import CSV.")}</td></tr>:null}</tbody></table></div></section>
  <small style={{color:"var(--color-text-main,inherit)"}}>{t("Data is stored as monthly upstream purchase records. The provided sample workbook is a format example; its example rows are not automatically treated as verified live purchases.")}</small>
 </main>;
}
