import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { useState } from "react";
import { calculatePurchase, verifiedUpstreamVat, type VatSettings } from "../lib/billing-vat";
type VatMode = VatSettings["mode"];
import {useUiLanguage} from "../lib/use-ui-language";
import { getAdminSession, getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { readVendorDirectory, VendorDirectoryInputError, writeVendorDirectory } from "../lib/upstream-vendor-directory.server";
import { csvCell } from "../lib/btrc-client-report-data";

const HEADERS = ["operator_type","operator_name","bandwidth_allocation","unit_price","bw_distribution_point","activation_date","from_date","to_date","buying_price"] as const;
type UpstreamRow = {id:number;operator_type:string;operator_name:string;bandwidth_allocation:number;unit_price:number|null;bw_distribution_point:string;activation_date:string;from_date:string;to_date:string;buying_price:number|null;report_month:string;created_at:string};
type PriceOption="as_recorded"|"with_vat"|"without_vat";
const legacyFields="id,operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_at";
const upstreamVatColumns=["price_mode","vat_mode","vat_percent","base_amount_paisa","vat_amount_paisa","total_amount_paisa"] as const;
async function hasUpstreamVatSchema(db:D1Database){
 try{
  const result=await db.prepare("PRAGMA table_info(btrc_upstream_records)").all<{name:string}>();
  if(result.success!==true||!Array.isArray(result.results)||result.results.some(row=>typeof row?.name!=="string"))throw Error("Schema observation unavailable");
  const names=new Set(result.results.map(row=>row.name));
  return upstreamVatColumns.every(name=>names.has(name));
 }catch{throw new Response("Upstream schema verification temporarily unavailable.",{status:503,headers:{"Cache-Control":"no-store"}});}
}
// A failed/malformed D1 result is not a verified empty report. Never emit a
// partial VAT CSV or zero totals because a later page failed.
async function readUpstreamRows<T>(pending:Promise<D1Result<T>>):Promise<T[]>{
 try{
  const result=await pending;
  if(result?.success!==true||!Array.isArray(result.results))throw Error("Unverified report response");
  return result.results;
 }catch{throw new Response("Upstream report temporarily unavailable. No verified report produced.",{status:503,headers:{"Cache-Control":"no-store"}});}
}
// Provider receipts are required before reporting a successful purchase save.
// A transport/receipt failure may be ambiguous: never retry an INSERT here.
function verifiedUpstreamInsert(result:unknown):boolean{
 if(!result||typeof result!=="object")return false;
 const receipt=result as {success?:unknown;meta?:{changes?:unknown}};
 return receipt.success===true&&receipt.meta?.changes===1;
}
function unverifiedUpstreamWrite(){
 return new Response("Purchase save could not be verified. Check the existing records before retrying.",{status:503,headers:{"Cache-Control":"no-store"}});
}
async function saveUpstreamInsert(statement:D1PreparedStatement){
 try{
  if(!verifiedUpstreamInsert(await statement.run()))throw Error("Unverified write receipt");
 }catch{throw unverifiedUpstreamWrite();}
}
const priceLabel=(option:PriceOption)=>option==="with_vat"?"Including VAT":option==="without_vat"?"Excluding VAT":"As recorded";
function projectedRow(row:UpstreamRow & Record<string,unknown>,option:PriceOption):UpstreamRow{
 const {id,operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_at}=row;
 const result={id,operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_at};
 if(option==="as_recorded")return result;
 const price=verifiedUpstreamVat(row);
 return {...result,unit_price:price?(option==="with_vat"?price.totalUnitPrice:price.baseUnitPrice):null,buying_price:price?(option==="with_vat"?price.totalPayable:price.baseAmount):null};
}
const importOperationPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function upstreamUploadHash(month:string,csv:string){
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([month,csv])));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}
const validMonth=(v:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
function parseCsv(text:string){
 const rows:string[][]=[];let row:string[]=[],cell="",quoted=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}else if(c==='"')quoted=true;else if(c===","){row.push(cell.trim());cell="";}else if(c==="\n"||c==="\r"){if(c==="\r"&&text[i+1]==="\n")i++;row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);row=[];cell="";}else cell+=c;}
 if(quoted)return [];
 row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);return rows;
}
function normalizeDate(v:string){const s=v.trim();if(validDate(s))return s;const m=/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(s);if(m)return m[3]+"-"+m[1].padStart(2,"0")+"-"+m[2].padStart(2,"0");return s;}
function validate(r:Record<string,string>){const month=r.report_month;const fields=["bandwidth_allocation","unit_price","buying_price"];if(fields.some(k=>!r[k]?.trim()))return false;const nums=fields.map(k=>Number(r[k]));if(!r.operator_type||!r.operator_name||!r.bw_distribution_point||!validMonth(month)||!validDate(r.activation_date)||!validDate(r.from_date)||!validDate(r.to_date)||Date.parse(r.to_date)<Date.parse(r.from_date)||nums.some(n=>!Number.isFinite(n)||n<0))return false;return true;}
async function auth(request:Request,context:any,permission:string,strictRead=false){const env=context.cloudflare.env as AuthEnv;const session=strictRead ? await getStaffSession(env,request,false,{throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); }) : await getAdminSession(env,request);if(!session)throw new Response("Unauthorized",{status:401});if(!hasPermission(session,permission))throw new Response("Forbidden",{status:403});return {env,session};}
export async function action({request,context}:ActionFunctionArgs){
 const {env,session}=await auth(request,context,"btrc.upstream.manage");if(!isSameOrigin(request))throw new Response("Invalid request origin",{status:403});const form=await request.formData();const intent=String(form.get("intent")||"");
 if(intent.startsWith("vendor-")){
  if(!["admin","super_admin"].includes(session.role)||!hasPermission(session,"btrc.upstream.view"))throw new Response("Forbidden",{status:403});
  try{return {ok:true,message:await writeVendorDirectory(env,form,session.staffId,intent)};}
  catch(error){return {ok:false,message:error instanceof VendorDirectoryInputError?error.message:"Directory save could not be verified. Check the record before retrying."};}
 }
 if(intent==="add"){
  const r=Object.fromEntries(HEADERS.map(k=>[k,String(form.get(k)||"").trim()])) as Record<string,string>;r.report_month=String(form.get("report_month")||"").trim();r.activation_date=normalizeDate(r.activation_date);r.from_date=normalizeDate(r.from_date);r.to_date=normalizeDate(r.to_date);
  const priceMode=String(form.get("price_mode")||"manual");
  if(priceMode!=="auto"&&priceMode!=="manual")return {ok:false,message:"Invalid price mode."};
  if(!r.bandwidth_allocation||!r.unit_price||(priceMode==="manual"&&!r.buying_price))return {ok:false,message:"Buying price inputs required."};
  const vatMode=String(form.get("vat_mode")||"disabled") as VatMode;
  if(vatMode!=="disabled"&&!hasPermission(session,"billing.vat.view"))throw new Response("Forbidden",{status:403});
  const vatRateInput=vatMode==="disabled"?"0":String(form.get("vat_percent")??"").trim();
  const vatRate=Number(vatRateInput);
  let amounts:ReturnType<typeof calculatePurchase>;
  try { amounts=calculatePurchase(priceMode,r.bandwidth_allocation,r.unit_price,priceMode==="manual"?r.buying_price:undefined,{mode:vatMode,rate:vatRateInput}); r.buying_price=String(amounts.public_package_price); } catch { return {ok:false,message:"Invalid buying price or VAT."}; }
  if(!validate(r))return {ok:false,message:"তথ্য যাচাই করুন: তারিখ, মাস, অপারেটর এবং সংখ্যার মান সঠিক হতে হবে।"};
  const schemaReady=await hasUpstreamVatSchema(env.DB);
  const values=[r.operator_type,r.operator_name,Number(r.bandwidth_allocation),Number(r.unit_price),r.bw_distribution_point,r.activation_date,r.from_date,r.to_date,Number(r.buying_price),r.report_month,session.staffId];
  if(!schemaReady){
   // Old and partially upgraded installations may still record ordinary
   // purchases. Never discard explicitly requested VAT or pretend it was saved.
   if(vatMode!=="disabled")return {ok:false,message:"VAT setup is not ready. No record was saved."};
   await saveUpstreamInsert(env.DB.prepare("INSERT INTO btrc_upstream_records (operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(...values));
  }else{
   await saveUpstreamInsert(env.DB.prepare("INSERT INTO btrc_upstream_records (operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_by,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(...values,priceMode,vatMode,vatRate,Math.round(amounts.base_amount*100),Math.round(amounts.vat_amount*100),Math.round(amounts.total_amount*100)));
  }
  return {ok:true,message:"Upstream record সংরক্ষণ হয়েছে।"};
 }
 if(intent==="import"){
  const reportMonth=String(form.get("report_month")||"").trim();const raw=String(form.get("csv")||"").replace(/^\uFEFF/,"");
  if(!validMonth(reportMonth))return {ok:false,message:"সঠিক Report Month নির্বাচন করুন।"};
  const rows=parseCsv(raw);if(rows.length<2)return {ok:false,message:"Header সহ অন্তত একটি CSV data row দিন।"};
  const header=rows[0].map(x=>x.toLowerCase());const idx=HEADERS.map(h=>header.indexOf(h));if(idx.some(i=>i<0))return {ok:false,message:"CSV header নমুনা ফাইলের ৯টি field name-এর সঙ্গে মিলছে না।"};
  const data=rows.slice(1);if(data.length>2000)return {ok:false,message:"একবারে সর্বোচ্চ ২,০০০টি row import করা যাবে।"};
  const operation=String(form.get("import_operation")||"");
  if(!importOperationPattern.test(operation))return {ok:false,message:"Refresh the report and submit again. No rows were imported."};
  const hash=await upstreamUploadHash(reportMonth,raw);
  const guard="NOT EXISTS (SELECT 1 FROM btrc_upstream_import_receipts WHERE staff_id=? AND operation_id=?)";
  const stmts:D1PreparedStatement[]=[];let bad=0;
  for(const row of data){
   const r:Record<string,string>={};HEADERS.forEach((h,i)=>r[h]=row[idx[i]]||"");r.activation_date=normalizeDate(r.activation_date);r.from_date=normalizeDate(r.from_date);r.to_date=normalizeDate(r.to_date);r.report_month=reportMonth;
   if(!validate(r)){bad++;continue;}
   stmts.push(env.DB.prepare("INSERT INTO btrc_upstream_records (operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_by) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE "+guard)
    .bind(r.operator_type,r.operator_name,Number(r.bandwidth_allocation),Number(r.unit_price),r.bw_distribution_point,r.activation_date,r.from_date,r.to_date,Number(r.buying_price),reportMonth,session.staffId,session.staffId,operation));
  }
  if(!stmts.length)return {ok:false,message:"0টি row import হয়েছে; "+bad+"টি invalid row বাদ গেছে।"};
  try{
   // D1 batch runs in one transaction: failed rows roll back the receipt; if
   // a receipt already exists, every purchase INSERT is a no-op.
   const receipts=await env.DB.batch([
    ...stmts,
    env.DB.prepare("INSERT OR IGNORE INTO btrc_upstream_import_receipts (staff_id,operation_id,payload_sha256,imported_rows,invalid_rows) VALUES (?,?,?,?,?)")
     .bind(session.staffId,operation,hash,stmts.length,bad),
    env.DB.prepare("SELECT payload_sha256,imported_rows,invalid_rows FROM btrc_upstream_import_receipts WHERE staff_id=? AND operation_id=?")
     .bind(session.staffId,operation)
   ]);
   if(!Array.isArray(receipts)||receipts.length!==stmts.length+2||receipts.some(r=>r?.success!==true))throw Error("Unverified import receipts");
   const changes=receipts[stmts.length].meta?.changes;
   if((changes!==0&&changes!==1)||receipts.slice(0,stmts.length).some(r=>r.meta?.changes!==changes))throw Error("Unverified changes");
   const final=receipts[stmts.length+1].results;
   const saved=final?.[0] as {payload_sha256?:string;imported_rows?:number;invalid_rows?:number}|undefined;
   if(!saved||final?.length!==1||typeof saved.payload_sha256!=="string")throw Error("Missing import receipt");
   if(saved.payload_sha256!==hash)return {ok:false,message:"This upload ID already belongs to a different CSV. No new rows were imported."};
   if(saved.imported_rows!==stmts.length||saved.invalid_rows!==bad)throw Error("Unverified import counts");
   return {ok:bad===0,message:saved.imported_rows+"টি row import হয়েছে; "+saved.invalid_rows+"টি invalid row বাদ গেছে।"};
  }catch{
   // Keep the same token on an uncertain result, including a lost response
   // after commit. An identical retry can recover the verified receipt.
   return {ok:false,importRetryOperation:operation,importRetryMonth:reportMonth,message:"Import could not be verified. Retry the same CSV from this form to check its result without importing it twice."};
  }
 }
 return {ok:false,message:"Unknown action."};
}
export async function loader({request,context}:LoaderFunctionArgs){
 const {env,session}=await auth(request,context,"btrc.upstream.view",true);
 const url=new URL(request.url);
 const month=(url.searchParams.get("month")||new Date(Date.now()+6*60*60*1000).toISOString().slice(0,7)).trim();
 if(!validMonth(month))throw new Response("Invalid report month",{status:400});
 const requested=url.searchParams.get("vat_option")||"as_recorded";
 if(requested!=="as_recorded"&&requested!=="with_vat"&&requested!=="without_vat")throw new Response("Invalid VAT option",{status:400});
 const vatOption:PriceOption=requested;
 const vatPermission=hasPermission(session,"billing.vat.view"),canExport=hasPermission(session,"btrc.upstream.export"),canManage=hasPermission(session,"btrc.upstream.manage");
 if(vatOption!=="as_recorded"&&!vatPermission)throw new Response("Forbidden",{status:403});
 const exporting=url.searchParams.get("format")==="csv";
 const canViewDirectory=["admin","super_admin"].includes(session.role);
 const directoryOpen=!exporting&&canViewDirectory&&url.searchParams.get("directory")==="1";
 // Report and legacy CSV remain available if the new directory migration is pending.
 const directory=directoryOpen?await readVendorDirectory(env.DB).catch(()=>null):null;
 if(exporting&&!canExport)throw new Response("Forbidden",{status:403});
 const vatSchemaReady=vatPermission&&await hasUpstreamVatSchema(env.DB);
 const canViewVat=vatSchemaReady,vatSchemaPending=vatPermission&&!vatSchemaReady;
 if(vatOption!=="as_recorded"&&!vatSchemaReady)throw new Response("VAT setup is not ready. Use the as-recorded report.",{status:409,headers:{"Cache-Control":"no-store"}});
 const writeCsv=(rows:UpstreamRow[])=>{
  const csv=[HEADERS.join(","),...rows.map(r=>HEADERS.map(h=>csvCell(r[h])).join(","))].join("\r\n");
  const suffix=vatOption==="with_vat"?"-With-VAT":vatOption==="without_vat"?"-Without-VAT":"";
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-BTRC-Upstream-'+month+suffix+'.csv"',"Cache-Control":"no-store"}});
 };
 if(vatOption!=="as_recorded"){
  // The existing report preview is limited to 2,000 rows. Read bounded batches
  // for complete verified monthly totals/export; never silently truncate.
  const rows:UpstreamRow[]=[];
  const fields=legacyFields+","+upstreamVatColumns.join(",");
  // Fence new append-only imports at the observed highest ID and use a
  // deterministic ID cursor. This is not a transaction-wide D1 snapshot:
  // existing-row modifications still require a separate snapshot protocol.
  const [boundary]=await readUpstreamRows(env.DB.prepare("SELECT COUNT(*) AS total,MAX(id) AS max_id FROM btrc_upstream_records WHERE report_month=?").bind(month).all<{total:number;max_id:number|null}>());
  if(!boundary||!Number.isSafeInteger(boundary.total)||boundary.total<0||
     (boundary.total===0?boundary.max_id!==null:!Number.isSafeInteger(boundary.max_id)||Number(boundary.max_id)<1)){
   throw new Response("Upstream report boundary unavailable.",{status:503,headers:{"Cache-Control":"no-store"}});
  }
  if(boundary.total>10000)throw new Response("VAT report exceeds the 10,000 record verification limit; no partial export produced.",{status:422});
  let cursor=0;
  const maxId=boundary.max_id??0;
  for(;;){
   const values=await readUpstreamRows(env.DB.prepare("SELECT "+fields+" FROM btrc_upstream_records WHERE report_month=? AND id>? AND id<=? ORDER BY id LIMIT 250").bind(month,cursor,maxId).all<UpstreamRow & Record<string,unknown>>());
   if(values.length>250||rows.length+values.length>boundary.total)throw new Response("Upstream report changed. Retry the report.",{status:409,headers:{"Cache-Control":"no-store"}});
   for(const row of values){
    if(!row||!Number.isSafeInteger(row.id)||row.id<=cursor||row.id>maxId||row.report_month!==month||typeof row.operator_name!=="string"){
     throw new Response("Upstream report page invalid.",{status:503,headers:{"Cache-Control":"no-store"}});
    }
    cursor=row.id;
    rows.push(projectedRow(row,vatOption));
   }
   if(values.length<250||cursor===maxId)break;
  }
  if(rows.length!==boundary.total)throw new Response("Upstream report changed. Retry the report.",{status:409,headers:{"Cache-Control":"no-store"}});
  // Match SQLite's default BINARY operator-name ordering (UTF-8 bytes) before
  // serving the existing report and its nine-column CSV.
  const encoder=new TextEncoder();
  const keyed=rows.map(row=>({row,key:encoder.encode(row.operator_name)}));
  keyed.sort((a,b)=>{
   for(let i=0;i<Math.min(a.key.length,b.key.length);i++)if(a.key[i]!==b.key[i])return a.key[i]-b.key[i];
   return a.key.length-b.key.length||a.row.id-b.row.id;
  });
  for(let i=0;i<rows.length;i++)rows[i]=keyed[i].row;
  const vatMissing=rows.filter(r=>r.buying_price===null||r.unit_price===null).length;
  if(exporting){
   if(vatMissing)throw new Response("VAT CSV unavailable: some records lack verified VAT amounts.",{status:409,headers:{"Cache-Control":"no-store"}});
   return writeCsv(rows);
  }
  const months=await readUpstreamRows(env.DB.prepare("SELECT report_month,COUNT(*) AS total FROM btrc_upstream_records GROUP BY report_month ORDER BY report_month DESC LIMIT 60").all<{report_month:string;total:number}>());
  const summary={total:rows.length,bandwidth:rows.reduce((s,r)=>s+Number(r.bandwidth_allocation||0),0),buying:vatMissing?null:rows.reduce((s,r)=>s+Math.round(Number(r.buying_price)*100),0)/100};
  return {directory,directoryOpen,canViewDirectory,month,importOperation:canManage?crypto.randomUUID():null,rows:rows.slice(0,2000),months,summary,canManage,canExport,canViewVat,vatSchemaPending,vatOption,vatMissing};
 }
 if(exporting){
  const rows=await readUpstreamRows(env.DB.prepare("SELECT "+legacyFields+" FROM btrc_upstream_records WHERE report_month=? ORDER BY operator_name,id").bind(month).all<UpstreamRow>());
  return writeCsv(rows);
 }
 const [rows,months,summary]=await Promise.all([
  readUpstreamRows(env.DB.prepare("SELECT "+legacyFields+" FROM btrc_upstream_records WHERE report_month=? ORDER BY operator_name,id LIMIT 2000").bind(month).all<UpstreamRow>()),
  readUpstreamRows(env.DB.prepare("SELECT report_month,COUNT(*) AS total FROM btrc_upstream_records GROUP BY report_month ORDER BY report_month DESC LIMIT 60").all<{report_month:string;total:number}>()),
  readUpstreamRows(env.DB.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(bandwidth_allocation),0) AS bandwidth,COALESCE(SUM(buying_price),0) AS buying FROM btrc_upstream_records WHERE report_month=?").bind(month).all<{total:number;bandwidth:number;buying:number}>())
 ]);
 const aggregate=summary[0];
 if(summary.length!==1||!aggregate||!Number.isSafeInteger(aggregate.total)||aggregate.total<0||
    typeof aggregate.bandwidth!=="number"||!Number.isFinite(aggregate.bandwidth)||
    typeof aggregate.buying!=="number"||!Number.isFinite(aggregate.buying)){
  throw new Response("Upstream summary unavailable. No verified totals produced.",{status:503,headers:{"Cache-Control":"no-store"}});
 }
 return {directory,directoryOpen,canViewDirectory,month,importOperation:canManage?crypto.randomUUID():null,rows,months,summary:aggregate,canManage,canExport,canViewVat,vatSchemaPending,vatOption,vatMissing:0};
}
export default function BtrcUpstreamReport(){
 const {t}=useUiLanguage();
 const d=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 const [priceMode,setPriceMode]=useState<"auto"|"manual">("auto");
 const [bandwidth,setBandwidth]=useState("");const [unitPrice,setUnitPrice]=useState("");
 const [vatMode,setVatMode]=useState<VatMode>("disabled");const [vatRate,setVatRate]=useState("");const [manualPrice,setManualPrice]=useState("");
 let vatPreview:ReturnType<typeof calculatePurchase>|null=null;try{if(bandwidth&&unitPrice&&(priceMode==="auto"||manualPrice))vatPreview=calculatePurchase(priceMode,bandwidth,unitPrice,priceMode==="manual"?manualPrice:undefined,{mode:d.canViewVat?vatMode:"disabled",rate:!d.canViewVat||vatMode==="disabled"?"0":vatRate});}catch{}
 let autoPrice="";try {if(bandwidth&&unitPrice)autoPrice=calculatePurchase("auto",bandwidth,unitPrice,undefined,{mode:"disabled",rate:0}).total_amount.toFixed(2);}catch{}
 const displayResultMessage=(message:string)=>{
  const imported=/^(\d+)টি row import হয়েছে; (\d+)টি invalid row বাদ গেছে।$/.exec(message);
  return imported?(`${imported[1]} ${t("rows imported")} · ${imported[2]} ${t("invalid rows skipped")}`):t(message);
 };const panel:React.CSSProperties={background:"#fff",border:"1px solid #dce6ed",borderRadius:12,padding:14};const input:React.CSSProperties={width:"100%",height:38,padding:"0 9px",border:"1px solid #d4e0e7",borderRadius:7};const label:React.CSSProperties={display:"grid",gap:5,fontSize:11,fontWeight:700,color:"#31566a"};const btn:React.CSSProperties={height:38,padding:"0 14px",border:0,borderRadius:7,background:"#087eae",color:"#fff",fontWeight:700,cursor:"pointer"};
 return <main style={{display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:14,minWidth:0,color:"#173448"}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}><div><small>{t("JupiterBD ERP / BTRC")}</small><h1 style={{margin:"5px 0",fontSize:24}}>{t("BTRC Monthly DIS – Upstream Report")}</h1><small>{t("IIG / upstream bandwidth purchase records")}</small></div>{d.canExport&&d.vatMissing===0?<a href={"/reports/btrc-upstream?month="+d.month+"&format=csv&vat_option="+d.vatOption} style={{...btn,display:"inline-flex",alignItems:"center",textDecoration:"none"}}>{t("Export CSV")}</a>:null}</header>
  {d.canViewDirectory?<a href={"?month="+d.month+"&directory=1#vendor-directory"}>{t("Upstream Vendor & IP Directory")}</a>:null}
  {result?.message?<div role="status" style={{padding:11,borderRadius:8,background:result.ok?"#edf9f1":"#fff4e5",color:result.ok?"#176044":"#805b12"}}>{displayResultMessage(result.message)}</div>:null}
  {d.directoryOpen?<section id="vendor-directory" style={panel}><h2>{t("Upstream Vendor & IP Directory")}</h2><p>{t("An active MikroTik interface graph enables internal alerts. This directory does not provision devices or send messages.")}</p>{d.directory?<VendorDirectory directory={d.directory} canManage={d.canManage} t={t}/>:<p role="status">{t("Directory storage is unavailable or its migration is pending. The existing report is still available.")}</p>}</section>:null}
  <section style={panel}><Form method="get" style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}><label style={label}>{t("Report Month")}<input type="month" name="month" defaultValue={d.month} style={input}/></label>{d.canViewVat?<label style={label}>{t("Price option")}<select name="vat_option" key={d.vatOption} defaultValue={d.vatOption} style={input}><option value="as_recorded">{t("As recorded")}</option><option value="without_vat">{t("Excluding VAT")}</option><option value="with_vat">{t("Including VAT")}</option></select></label>:null}<button style={btn}>{t("View Month")}</button></Form><div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:12}}>{d.months.map(m=><a key={m.report_month} href={"/reports/btrc-upstream?month="+m.report_month+"&vat_option="+d.vatOption} style={{padding:"6px 9px",border:"1px solid #dce6ed",borderRadius:7,fontSize:12}}>{m.report_month} · {m.total}</a>)}</div></section>
  <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:10}}><div style={panel}><small>{t("Records")}</small><h2 style={{margin:4}}>{Number(d.summary.total).toLocaleString("en-BD")}</h2></div><div style={panel}><small>{t("Total Bandwidth (Mbps)")}</small><h2 style={{margin:4}}>{Number(d.summary.bandwidth).toLocaleString("en-BD")}</h2></div><div style={panel}><small>{t("Total Buying Price (BDT)")} · {t(priceLabel(d.vatOption))}</small><h2 style={{margin:4}}>{d.summary.buying===null?t("Unavailable"):"৳"+Number(d.summary.buying).toLocaleString("en-BD")}</h2></div></section>
  {d.vatSchemaPending?<p role="status">{t("VAT setup is not ready. Existing purchase records and CSV remain available.")}</p>:null}
  {d.vatMissing>0?<p role="status">{d.vatMissing} {t("records lack verified VAT amounts. VAT CSV and monthly buying total are unavailable; original records are unchanged.")}</p>:null}
  {d.canManage?<section style={panel}><h2 style={{fontSize:16,margin:"0 0 12px"}}>{t("Add Upstream Record")}</h2><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><input type="hidden" name="intent" value="add"/><label style={label}>{t("Report Month")}<input type="month" name="report_month" defaultValue={d.month} required style={input}/></label><label style={label}>{t("Operator Type")}<input name="operator_type" list={d.directory?"vendor-dir-category":undefined} placeholder="IIG" required style={input}/></label><label style={label}>{t("Operator Name")}<input name="operator_name" list={d.directory?"vendor-dir-vendor":undefined} required style={input}/></label><label style={label}>{t("Bandwidth Allocation (Mbps)")}<input type="number" min="0" step="0.01" name="bandwidth_allocation" list={d.directory?"vendor-dir-bandwidth":undefined} value={bandwidth} onChange={e=>setBandwidth(e.target.value)} required style={input}/></label><label style={label}>{t("Unit Price")}<input type="number" min="0" step="0.01" name="unit_price" value={unitPrice} onChange={e=>setUnitPrice(e.target.value)} required style={input}/></label><label style={label}>{t("Bandwidth Distribution Point")}<input name="bw_distribution_point" defaultValue="NOC" required style={input}/></label><label style={label}>{t("Activation Date")}<input type="date" name="activation_date" required style={input}/></label><label style={label}>{t("From Date")}<input type="date" name="from_date" required style={input}/></label><label style={label}>{t("To Date")}<input type="date" name="to_date" required style={input}/></label><label style={label}>{t("Buying Price Mode")}<select name="price_mode" value={priceMode} onChange={e=>{if(e.target.value==="manual"){setManualPrice(autoPrice);setPriceMode("manual");}else setPriceMode("auto");}} style={input}><option value="auto">{t("Auto")}</option><option value="manual">{t("Manual")}</option></select></label><label style={label}>{t("Buying Price (BDT)")}{priceMode==="auto"?<input key="auto" name="buying_price" value={autoPrice} readOnly style={input}/>:<input key="manual" type="number" min="0" step="0.01" name="buying_price" value={manualPrice} onChange={e=>setManualPrice(e.target.value)} required style={input}/>}</label>{d.canViewVat?<><label style={label}>{t("VAT Mode")}<select name="vat_mode" value={vatMode} onChange={e=>setVatMode(e.target.value as VatMode)} style={input}><option value="disabled">{t("VAT Disabled")}</option><option value="included">{t("VAT Included")}</option><option value="excluded">{t("VAT Excluded")}</option></select></label>{vatMode!=="disabled"?<label style={label}>{t("VAT Rate (%)")}<input type="number" min="0" max="100" step="0.01" name="vat_percent" value={vatRate} onChange={e=>setVatRate(e.target.value)} required style={input}/></label>:null}</>:null}{d.canViewVat?<small style={{gridColumn:"1 / -1"}}>{t("The selected VAT mode applies to both the entered unit price and buying price. Totals use saved amounts; rounded unit prices may not multiply exactly to the total.")}</small>:null}{d.canViewVat&&vatPreview?<div aria-live="polite" style={{gridColumn:"1 / -1"}}>{t("Base Amount")}: ৳{vatPreview.base_amount.toFixed(2)} · VAT: ৳{vatPreview.vat_amount.toFixed(2)} · {t("Total Payable")}: ৳{vatPreview.total_amount.toFixed(2)}</div>:null}<div style={{display:"flex",alignItems:"end"}}><button style={btn}>{t("Save Record")}</button></div></Form></section>:null}
  {d.canManage?<section style={panel}><h2 style={{fontSize:16,margin:"0 0 8px"}}>{t("Bulk Import (Excel-compatible CSV)")}</h2><p style={{fontSize:12,color:"#687d8b"}}>{t("Open the Excel workbook, use Save As → CSV UTF-8, then paste the CSV content below. The header must match the nine field names in the sample workbook.")}</p><Form method="post" style={{display:"grid",gap:9}}><input type="hidden" name="intent" value="import"/><input type="hidden" name="report_month" value={d.month}/><input type="hidden" name="import_operation" value={result?.importRetryMonth===d.month?result.importRetryOperation:d.importOperation??""}/><textarea name="csv" required rows={5} placeholder="operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price" style={{...input,height:"auto",padding:10,fontFamily:"monospace",fontSize:11}}/><button style={{...btn,justifySelf:"start"}}>{t("Import CSV Rows")}</button></Form></section>:null}
  <section style={panel}><div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><b>{d.month} · Upstream Records · {t(priceLabel(d.vatOption))}</b><small>{t("Showing")} {d.rows.length} {t("rows (max 2,000)")}</small></div><div style={{overflow:"auto",maxHeight:620,marginTop:10}}><table style={{borderCollapse:"collapse",minWidth:1150,width:"100%",fontSize:11}}><thead style={{position:"sticky",top:0,background:"#24465d",color:"#fff"}}><tr>{HEADERS.map(h=><th key={h} style={{padding:9,textAlign:"left",whiteSpace:"nowrap"}}>{t(({operator_type:"Operator Type",operator_name:"Operator Name",bandwidth_allocation:"Bandwidth Allocation",unit_price:"Unit Price",bw_distribution_point:"Bandwidth Distribution Point",activation_date:"Activation Date",from_date:"From Date",to_date:"To Date",buying_price:"Buying Price"} as Record<string,string>)[h]||h)}</th>)}</tr></thead><tbody>{d.rows.map(r=><tr key={r.id}>{HEADERS.map(h=><td key={h} style={{padding:8,borderBottom:"1px solid #e8eef2",whiteSpace:"nowrap"}}>{String(r[h]??"—")}</td>)}</tr>)}{!d.rows.length?<tr><td colSpan={9} style={{padding:20,textAlign:"center"}}>{t("No upstream records for this month. Add a record or import CSV.")}</td></tr>:null}</tbody></table></div></section>
  <small style={{color:"#718096"}}>{t("Data is stored as monthly upstream purchase records. The provided sample workbook is a format example; its example rows are not automatically treated as verified live purchases.")}</small>
 </main>;
}

const directoryGrid:React.CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,14rem),1fr))",gap:12};
const vendorInputLabels=[
 ["name","Vendor name"],["category","Category"],["asn","ASN"],["ipv4Peer","IPv4 peer"],["ipv6Peer","IPv6 peer"],["vlan","VLAN"],
 ["bandwidth","Bandwidth (Mbps)"],["threshold","Utilization threshold (%)"],["alertCooldown","Incident cooldown after recovery (minutes; default 15)"],["nocPhone","NOC phone"],["nocEmail","NOC email"],["nocWhatsApp","NOC WhatsApp number"],
] as const;
const vendorAreas=[["ipBlocks","IP blocks (CIDR)"],["bgpMapping","BGP mapping"],["mrtgMapping","MRTG mapping"],["snmpMapping","SNMP mapping"],["rates","Category rates: category, buy rate, VAT %, AIT % (one per line)"]] as const;
type Directory=NonNullable<Awaited<ReturnType<typeof readVendorDirectory>>>;
function VendorDirectory({directory,canManage,t}:{directory:Directory;canManage:boolean;t:(key:string)=>string}){
 const [hideBroken,setHideBroken]=useState<Record<string,boolean>>({});
 const presets=(kind:string)=>directory.presets.filter(item=>item.kind===kind);
 const renderForm=(vendor?:Directory["vendors"][number])=><Form method="post" encType="multipart/form-data" style={directoryGrid} key={vendor?.revision??"new"}>
  <input type="hidden" name="intent" value="vendor-save"/>
  {vendor?<><input type="hidden" name="id" value={vendor.id}/><input type="hidden" name="revision" value={vendor.revision}/></>:null}
  {vendorInputLabels.map(([field,label])=>{
    const preset=field==="name"?"vendor":field==="category"?"category":field==="bandwidth"?"bandwidth":field==="threshold"?"threshold":undefined;
    const saved=field==="name"?vendor?.name:field==="category"?vendor?.category:vendor?.details[field];
    return <label key={field} style={{display:"grid",gap:4}}>{t(label)}<input name={field} list={preset?"vendor-dir-"+preset:undefined} defaultValue={saved??(field==="threshold"?presets("threshold")[0]?.value:undefined)} type={field==="nocEmail"?"email":field==="nocPhone"||field==="nocWhatsApp"?"tel":"text"} required={field==="name"||field==="category"}/></label>;
  })}
  <label style={{display:"grid",gap:4}}>{t("MikroTik interface graph")}<select name="monitorGraphId" defaultValue={vendor?.details.monitorGraphId??""}><option value="">{t("Internal monitoring off")}</option>{directory.graphs.map(graph=><option key={graph.id} value={graph.id}>{graph.router_name} · {graph.interface_name} · {graph.title}</option>)}{vendor?.details.monitorGraphId&&!directory.graphs.some(graph=>String(graph.id)===vendor.details.monitorGraphId)?<option value={vendor.details.monitorGraphId}>{t("Current graph unavailable")}</option>:null}</select><small>{t("Choose a specific interface to detect link-down and utilization using existing telemetry.")}</small></label>
  <label style={{display:"grid",gap:4}}>{t("Link role")}<select name="linkRole" defaultValue={vendor?.details.linkRole}><option value="">{t("Not set")}</option><option value="primary">{t("Primary")}</option><option value="backup">{t("Backup")}</option></select></label>
  <label style={{display:"grid",gap:4}}>{t("Link-down notification preference")}<select name="linkDownChannel" defaultValue={vendor?.details.linkDownChannel}><option value="">{t("Off")}</option><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option></select><small>{t("Preference only. No message is sent by this directory.")}</small></label>
  {vendorAreas.map(([field,label])=><label key={field} style={{display:"grid",gap:4}}>{t(label)}<textarea name={field} rows={3} defaultValue={vendor?.details[field]}/></label>)}
  <label style={{display:"grid",gap:4}}>{t("Vendor logo")}<input type="file" name="logo" accept="image/png,image/jpeg,image/webp"/></label>
  <label style={{display:"grid",gap:4}}>{t("Contract PDF")}<input type="file" name="contract" accept="application/pdf"/></label>
  <button type="submit" style={{alignSelf:"end"}}>{t("Save Vendor")}</button>
 </Form>;
 return <>
  {["vendor","category","bandwidth","threshold"].map(kind=><datalist key={kind} id={"vendor-dir-"+kind}>{presets(kind).map(item=><option key={item.id} value={item.value}/>)}</datalist>)}
  {canManage?<><details><summary>{t("Editable DB Defaults")}</summary><Form method="post"><button name="intent" value="vendor-import-presets">{t("Import Editable DB Defaults")}</button></Form>
   <div style={directoryGrid}>{directory.presets.map(item=><Form method="post" key={item.id+item.value}>
    <input type="hidden" name="id" value={item.id}/><input type="hidden" name="kind" value={item.kind}/>
    <label style={{display:"grid"}}>{t(item.kind)}<input name="value" defaultValue={item.value} required/></label><button name="intent" value="vendor-save-preset">{t("Save preset")}</button>
   </Form>)}</div></details>
   <details><summary>{t("Add Vendor")}</summary>{renderForm()}</details>
  </>:null}
  {directory.vendors.map(vendor=>{
    const asset="/reports/btrc-upstream/vendor-file/"+encodeURIComponent(vendor.id)+"/";
    return <details key={vendor.id} style={{borderBlockStart:"1px solid #dce6ed",paddingBlock:8}}>
      <summary>{vendor.hasLogo&&!hideBroken[vendor.id+vendor.revision]?<img width={30} height={30} alt="" style={{verticalAlign:"middle",objectFit:"contain"}} src={asset+"logo"} onError={()=>setHideBroken(prev=>({...prev,[vendor.id+vendor.revision]:true}))}/>:<span aria-hidden="true">{vendor.name.slice(0,2).toUpperCase()} </span>}{vendor.name} · {vendor.category}</summary>
      <dl style={directoryGrid}>{[...vendorInputLabels.slice(2),...vendorAreas,["linkRole","Link role"],["linkDownChannel","Link-down preference"]].map(([field,label])=>vendor.details[field]?<div key={field}><dt><b>{t(label)}</b></dt><dd style={{margin:0,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{vendor.details[field]}</dd></div>:null)}</dl>
      <div style={{display:"flex",flexWrap:"wrap",gap:12}}>
       {vendor.hasContract?<a href={asset+"contract"}>{t("Download contract PDF")}</a>:null}
       {vendor.details.nocPhone?<a href={"tel:"+vendor.details.nocPhone}>{t("Call NOC")}</a>:null}
       {vendor.details.nocEmail?<a href={"mailto:"+vendor.details.nocEmail}>{t("Email NOC")}</a>:null}
       {vendor.details.nocEmail?<a href={"mailto:"+vendor.details.nocEmail+"?subject="+encodeURIComponent(t("NOC incident ticket")+" | "+vendor.name)}>{t("Draft NOC ticket")}</a>:null}
      </div>
      {directory.alerts.some(alert=>alert.vendor_id===vendor.id)?<section><h4>{t("Recent monitoring incidents")}</h4><ul>{directory.alerts.filter(alert=>alert.vendor_id===vendor.id).slice(0,20).map((alert,i)=><li key={alert.condition+":"+alert.detected_at_ms+":"+i}>
        {t(alert.condition==="link_down"?"Link down":"High utilization")}{alert.utilization_pct===null?"":" · "+alert.utilization_pct.toFixed(1)+"%"} · <time dateTime={new Date(alert.detected_at_ms).toISOString()}>{new Date(alert.detected_at_ms).toISOString().replace("T"," ").slice(0,16)} UTC</time> · {t(alert.resolved_at_ms?"Resolved":"Open")} · {t(alert.delivery_reason)}
      </li>)}</ul></section>:null}
      {canManage?<details><summary>{t("Edit Vendor")}</summary>{renderForm(vendor)}</details>:null}
    </details>;
  })}
  {!directory.vendors.length?<p>{t("No vendors have been registered.")}</p>:null}
 </>;
}
