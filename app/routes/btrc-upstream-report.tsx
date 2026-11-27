import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { useState } from "react";
import { calculatePurchase, type VatSettings } from "../lib/billing-vat";
type VatMode = VatSettings["mode"];
import {useUiLanguage} from "../lib/use-ui-language";
import { getAdminSession, getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const HEADERS = ["operator_type","operator_name","bandwidth_allocation","unit_price","bw_distribution_point","activation_date","from_date","to_date","buying_price"] as const;
type UpstreamRow = {id:number;operator_type:string;operator_name:string;bandwidth_allocation:number;unit_price:number;bw_distribution_point:string;activation_date:string;from_date:string;to_date:string;buying_price:number;report_month:string;created_at:string};
const validMonth=(v:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"));
function parseCsv(text:string){
 const rows:string[][]=[];let row:string[]=[],cell="",quoted=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}else if(c==='"')quoted=true;else if(c===","){row.push(cell.trim());cell="";}else if(c==="\n"||c==="\r"){if(c==="\r"&&text[i+1]==="\n")i++;row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);row=[];cell="";}else cell+=c;}
 row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);return rows;
}
function normalizeDate(v:string){const s=v.trim();if(validDate(s))return s;const m=/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(s);if(m)return m[3]+"-"+m[1].padStart(2,"0")+"-"+m[2].padStart(2,"0");return s;}
function validate(r:Record<string,string>){const month=r.report_month;const nums=["bandwidth_allocation","unit_price","buying_price"].map(k=>Number(r[k]));if(!r.operator_type||!r.operator_name||!r.bw_distribution_point||!validMonth(month)||!validDate(r.activation_date)||!validDate(r.from_date)||!validDate(r.to_date)||Date.parse(r.to_date)<Date.parse(r.from_date)||nums.some(n=>!Number.isFinite(n)||n<0))return false;return true;}
async function auth(request:Request,context:any,permission:string,strictRead=false){const env=context.cloudflare.env as AuthEnv;const session=strictRead ? await getStaffSession(env,request,false,{throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); }) : await getAdminSession(env,request);if(!session)throw new Response("Unauthorized",{status:401});if(!hasPermission(session,permission))throw new Response("Forbidden",{status:403});return {env,session};}
export async function action({request,context}:ActionFunctionArgs){
 const {env,session}=await auth(request,context,"btrc.upstream.manage");const form=await request.formData();const intent=String(form.get("intent")||"");
 if(intent==="add"){
  const r=Object.fromEntries(HEADERS.map(k=>[k,String(form.get(k)||"").trim()])) as Record<string,string>;r.report_month=String(form.get("report_month")||"").trim();r.activation_date=normalizeDate(r.activation_date);r.from_date=normalizeDate(r.from_date);r.to_date=normalizeDate(r.to_date);
  const priceMode=String(form.get("price_mode")||"manual");
  if(priceMode!=="auto"&&priceMode!=="manual")return {ok:false,message:"Invalid price mode."};
  if(!r.bandwidth_allocation||!r.unit_price||(priceMode==="manual"&&!r.buying_price))return {ok:false,message:"Buying price inputs required."};
  const vatMode=String(form.get("vat_mode")||"disabled") as VatMode;
  const vatRateInput=vatMode==="disabled"?"0":String(form.get("vat_percent")??"").trim();
  const vatRate=Number(vatRateInput);
  let amounts:ReturnType<typeof calculatePurchase>;
  try { amounts=calculatePurchase(priceMode,r.bandwidth_allocation,r.unit_price,priceMode==="manual"?r.buying_price:undefined,{mode:vatMode,rate:vatRateInput}); r.buying_price=String(amounts.public_package_price); } catch { return {ok:false,message:"Invalid buying price or VAT."}; }
  if(!validate(r))return {ok:false,message:"তথ্য যাচাই করুন: তারিখ, মাস, অপারেটর এবং সংখ্যার মান সঠিক হতে হবে।"};
  await env.DB.prepare("INSERT INTO btrc_upstream_records (operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_by,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(r.operator_type,r.operator_name,Number(r.bandwidth_allocation),Number(r.unit_price),r.bw_distribution_point,r.activation_date,r.from_date,r.to_date,Number(r.buying_price),r.report_month,(session as any).userId??null,priceMode,vatMode,vatRate,Math.round(amounts.base_amount*100),Math.round(amounts.vat_amount*100),Math.round(amounts.total_amount*100)).run();
  return {ok:true,message:"Upstream record সংরক্ষণ হয়েছে।"};
 }
 if(intent==="import"){
  const reportMonth=String(form.get("report_month")||"").trim();const raw=String(form.get("csv")||"").replace(/^\uFEFF/,"");
  if(!validMonth(reportMonth))return {ok:false,message:"সঠিক Report Month নির্বাচন করুন।"};
  const rows=parseCsv(raw);if(rows.length<2)return {ok:false,message:"Header সহ অন্তত একটি CSV data row দিন।"};
  const header=rows[0].map(x=>x.toLowerCase());const idx=HEADERS.map(h=>header.indexOf(h));if(idx.some(i=>i<0))return {ok:false,message:"CSV header নমুনা ফাইলের ৯টি field name-এর সঙ্গে মিলছে না।"};
  const data=rows.slice(1);if(data.length>2000)return {ok:false,message:"একবারে সর্বোচ্চ ২,০০০টি row import করা যাবে।"};
  const stmts=[];let bad=0;
  for(const row of data){const r:Record<string,string>={};HEADERS.forEach((h,i)=>r[h]=row[idx[i]]||"");r.activation_date=normalizeDate(r.activation_date);r.from_date=normalizeDate(r.from_date);r.to_date=normalizeDate(r.to_date);r.report_month=reportMonth;if(!validate(r)){bad++;continue;}stmts.push(env.DB.prepare("INSERT INTO btrc_upstream_records (operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(r.operator_type,r.operator_name,Number(r.bandwidth_allocation),Number(r.unit_price),r.bw_distribution_point,r.activation_date,r.from_date,r.to_date,Number(r.buying_price),reportMonth,(session as any).userId??null));}
  if(stmts.length)await env.DB.batch(stmts);
  return {ok:bad===0,message:stmts.length+"টি row import হয়েছে; "+bad+"টি invalid row বাদ গেছে।"};
 }
 return {ok:false,message:"Unknown action."};
}
export async function loader({request,context}:LoaderFunctionArgs){
 const {env,session}=await auth(request,context,"btrc.upstream.view",true);const url=new URL(request.url);const month=(url.searchParams.get("month")||new Date().toISOString().slice(0,7)).trim();if(!validMonth(month))throw new Response("Invalid report month",{status:400});
 if(url.searchParams.get("format")==="csv"){
  if(!hasPermission(session,"btrc.upstream.export"))throw new Response("Forbidden",{status:403});
  const mode=url.searchParams.get("vat_mode")||"original";
  if(!["original","with_vat","without_vat"].includes(mode))throw new Response("Invalid VAT mode",{status:400});
  const result=await env.DB.prepare("SELECT * FROM btrc_upstream_records WHERE report_month=? ORDER BY operator_name,id").bind(month).all<any>();
  const rows=result.results||[];
  if(mode!=="original"&&rows.some(r=>r.vat_mode==null||r.base_amount_paisa==null||r.total_amount_paisa==null||r.vat_amount_paisa==null))throw new Response("VAT information is missing for one or more historical records. Use Original CSV or verify their VAT details first.",{status:409,headers:{"Cache-Control":"no-store"}});
  const csvCell=(value:unknown)=>{let s=String(value??"");if(typeof value==="string"&&/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
  const csv=[HEADERS.join(","),...rows.map(r=>{
   if(mode==="original")return HEADERS.map(h=>csvCell(r[h])).join(",");
   const amount=Number(mode==="with_vat"?r.total_amount_paisa:r.base_amount_paisa)/100;
   const bandwidth=Number(r.bandwidth_allocation);
   if(!Number.isFinite(amount)||amount<0||!Number.isFinite(bandwidth)||bandwidth<0||(bandwidth===0&&amount!==0))throw new Response("Invalid historical tariff",{status:409});
   return HEADERS.map(h=>csvCell(h==="buying_price"?amount:h==="unit_price"?(bandwidth>0?Number((amount/bandwidth).toFixed(8)):0):r[h])).join(",");
  })].join("\r\n");
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-BTRC-Upstream-'+month+'-'+mode+'.csv"',"Cache-Control":"no-store"}});
 }
 const [rows,months,summary]=await Promise.all([
  env.DB.prepare("SELECT * FROM btrc_upstream_records WHERE report_month=? ORDER BY operator_name,id LIMIT 2000").bind(month).all<UpstreamRow>(),
  env.DB.prepare("SELECT report_month,COUNT(*) AS total FROM btrc_upstream_records GROUP BY report_month ORDER BY report_month DESC LIMIT 60").all<any>(),
  env.DB.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(bandwidth_allocation),0) AS bandwidth,COALESCE(SUM(buying_price),0) AS buying FROM btrc_upstream_records WHERE report_month=?").bind(month).first<any>()
 ]);
 return {month,rows:rows.results||[],months:months.results||[],summary:summary||{total:0,bandwidth:0,buying:0},canManage:hasPermission(session,"btrc.upstream.manage"),canExport:hasPermission(session,"btrc.upstream.export")};
}
export default function BtrcUpstreamReport(){
 const {t}=useUiLanguage();
 const [priceMode,setPriceMode]=useState<"auto"|"manual">("auto");
 const [bandwidth,setBandwidth]=useState("");const [unitPrice,setUnitPrice]=useState("");
 const [vatMode,setVatMode]=useState<VatMode>("disabled");const [vatRate,setVatRate]=useState("5");const [manualPrice,setManualPrice]=useState("");
 let vatPreview:ReturnType<typeof calculatePurchase>|null=null;try{if(bandwidth&&unitPrice&&(priceMode==="auto"||manualPrice))vatPreview=calculatePurchase(priceMode,bandwidth,unitPrice,priceMode==="manual"?manualPrice:undefined,{mode:vatMode,rate:vatMode==="disabled"?"0":vatRate});}catch{}
 let autoPrice="";try {if(bandwidth&&unitPrice)autoPrice=calculatePurchase("auto",bandwidth,unitPrice,undefined,{mode:"disabled",rate:0}).total_amount.toFixed(2);}catch{}
 const d=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 const displayResultMessage=(message:string)=>{
  const imported=/^(\d+)টি row import হয়েছে; (\d+)টি invalid row বাদ গেছে।$/.exec(message);
  return imported?(`${imported[1]} ${t("rows imported")} · ${imported[2]} ${t("invalid rows skipped")}`):t(message);
 };const panel:React.CSSProperties={background:"#fff",border:"1px solid #dce6ed",borderRadius:12,padding:14};const input:React.CSSProperties={width:"100%",height:38,padding:"0 9px",border:"1px solid #d4e0e7",borderRadius:7};const label:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"#31566a"};const btn:React.CSSProperties={height:38,padding:"0 14px",border:0,borderRadius:7,background:"#087eae",color:"#fff",fontWeight:700,cursor:"pointer"};
 return <main style={{display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:14,minWidth:0,color:"#173448"}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}><div><small>{t("JupiterBD ERP / BTRC")}</small><h1 style={{margin:"5px 0",fontSize:24}}>{t("BTRC Monthly DIS – Upstream Report")}</h1><small>{t("IIG / upstream bandwidth purchase records")}</small></div>{d.canExport?<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{(["original","without_vat","with_vat"] as const).map(mode=><a key={mode} href={"/reports/btrc-upstream?month="+d.month+"&format=csv&vat_mode="+mode} style={{...btn,display:"inline-flex",alignItems:"center",textDecoration:"none"}}>{t(mode==="original"?"Original CSV":mode==="with_vat"?"CSV Including VAT":"CSV Excluding VAT")}</a>)}</div>:null}</header>
  {result?.message?<div role="status" style={{padding:11,borderRadius:8,background:result.ok?"#edf9f1":"#fff4e5",color:result.ok?"#176044":"#805b12"}}>{displayResultMessage(result.message)}</div>:null}
  <section style={panel}><Form method="get" style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}><label style={label}>{t("Report Month")}<input type="month" name="month" defaultValue={d.month} style={input}/></label><button style={btn}>{t("View Month")}</button></Form><div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:12}}>{d.months.map(m=><a key={m.report_month} href={"/reports/btrc-upstream?month="+m.report_month} style={{padding:"6px 9px",border:"1px solid #dce6ed",borderRadius:7,fontSize:12}}>{m.report_month} · {m.total}</a>)}</div></section>
  <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:10}}><div style={panel}><small>{t("Records")}</small><h2 style={{margin:4}}>{Number(d.summary.total).toLocaleString("en-BD")}</h2></div><div style={panel}><small>{t("Total Bandwidth (Mbps)")}</small><h2 style={{margin:4}}>{Number(d.summary.bandwidth).toLocaleString("en-BD")}</h2></div><div style={panel}><small>{t("Total Buying Price (BDT)")}</small><h2 style={{margin:4}}>৳{Number(d.summary.buying).toLocaleString("en-BD")}</h2></div></section>
  {d.canManage?<section style={panel}><h2 style={{fontSize:16,margin:"0 0 12px"}}>{t("Add Upstream Record")}</h2><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><input type="hidden" name="intent" value="add"/><label style={label}>{t("Report Month")}<input type="month" name="report_month" defaultValue={d.month} required style={input}/></label><label style={label}>{t("Operator Type")}<input name="operator_type" placeholder="IIG" required style={input}/></label><label style={label}>{t("Operator Name")}<input name="operator_name" required style={input}/></label><label style={label}>{t("Bandwidth Allocation (Mbps)")}<input type="number" min="0" step="0.01" name="bandwidth_allocation" value={bandwidth} onChange={e=>setBandwidth(e.target.value)} required style={input}/></label><label style={label}>{t("Unit Price")}<input type="number" min="0" step="0.01" name="unit_price" value={unitPrice} onChange={e=>setUnitPrice(e.target.value)} required style={input}/></label><label style={label}>{t("Bandwidth Distribution Point")}<input name="bw_distribution_point" defaultValue="NOC" required style={input}/></label><label style={label}>{t("Activation Date")}<input type="date" name="activation_date" required style={input}/></label><label style={label}>{t("From Date")}<input type="date" name="from_date" required style={input}/></label><label style={label}>{t("To Date")}<input type="date" name="to_date" required style={input}/></label><label style={label}>{t("Buying Price Mode")}<select name="price_mode" value={priceMode} onChange={e=>{if(e.target.value==="manual"){setManualPrice(autoPrice);setPriceMode("manual");}else setPriceMode("auto");}} style={input}><option value="auto">{t("Auto")}</option><option value="manual">{t("Manual")}</option></select></label><label style={label}>{t("Buying Price (BDT)")}{priceMode==="auto"?<input key="auto" name="buying_price" value={autoPrice} readOnly style={input}/>:<input key="manual" type="number" min="0" step="0.01" name="buying_price" value={manualPrice} onChange={e=>setManualPrice(e.target.value)} required style={input}/>}</label><label style={label}>{t("VAT Mode")}<select name="vat_mode" value={vatMode} onChange={e=>setVatMode(e.target.value as VatMode)} style={input}><option value="disabled">{t("VAT Disabled")}</option><option value="included">{t("VAT Included")}</option><option value="excluded">{t("VAT Excluded")}</option></select></label>{vatMode!=="disabled"?<label style={label}>{t("VAT Rate (%)")}<input type="number" min="0" max="100" step="0.01" name="vat_percent" value={vatRate} onChange={e=>setVatRate(e.target.value)} required style={input}/></label>:null}{vatPreview?<div aria-live="polite" style={{gridColumn:"1 / -1"}}>{t("Base Amount")}: ৳{vatPreview.base_amount.toFixed(2)} · VAT: ৳{vatPreview.vat_amount.toFixed(2)} · {t("Total Payable")}: ৳{vatPreview.total_amount.toFixed(2)}</div>:null}<div style={{display:"flex",alignItems:"end"}}><button style={btn}>{t("Save Record")}</button></div></Form></section>:null}
  {d.canManage?<section style={panel}><h2 style={{fontSize:16,margin:"0 0 8px"}}>{t("Bulk Import (Excel-compatible CSV)")}</h2><p style={{fontSize:12,color:"#687d8b"}}>{t("Open the Excel workbook, use Save As → CSV UTF-8, then paste the CSV content below. The header must match the nine field names in the sample workbook.")}</p><Form method="post" style={{display:"grid",gap:9}}><input type="hidden" name="intent" value="import"/><input type="hidden" name="report_month" value={d.month}/><textarea name="csv" required rows={5} placeholder="operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price" style={{...input,height:"auto",padding:10,fontFamily:"monospace",fontSize:11}}/><button style={{...btn,justifySelf:"start"}}>{t("Import CSV Rows")}</button></Form></section>:null}
  <section style={panel}><div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><b>{d.month} · Upstream Records</b><small>{t("Showing")} {d.rows.length} {t("rows (max 2,000)")}</small></div><div style={{overflow:"auto",maxHeight:620,marginTop:10}}><table style={{borderCollapse:"collapse",minWidth:1150,width:"100%",fontSize:11}}><thead style={{position:"sticky",top:0,background:"#24465d",color:"#fff"}}><tr>{HEADERS.map(h=><th key={h} style={{padding:9,textAlign:"left",whiteSpace:"nowrap"}}>{t(({operator_type:"Operator Type",operator_name:"Operator Name",bandwidth_allocation:"Bandwidth Allocation",unit_price:"Unit Price",bw_distribution_point:"Bandwidth Distribution Point",activation_date:"Activation Date",from_date:"From Date",to_date:"To Date",buying_price:"Buying Price"} as Record<string,string>)[h]||h)}</th>)}</tr></thead><tbody>{d.rows.map(r=><tr key={r.id}>{HEADERS.map(h=><td key={h} style={{padding:8,borderBottom:"1px solid #e8eef2",whiteSpace:"nowrap"}}>{String(r[h]??"")}</td>)}</tr>)}{!d.rows.length?<tr><td colSpan={9} style={{padding:20,textAlign:"center"}}>{t("No upstream records for this month. Add a record or import CSV.")}</td></tr>:null}</tbody></table></div></section>
  <small style={{color:"#718096"}}>{t("Data is stored as monthly upstream purchase records. The provided sample workbook is a format example; its example rows are not automatically treated as verified live purchases.")}</small>
 </main>;
}
