import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission} from "../lib/auth.server";
import {featureEnabled} from "../lib/enterprise-controls.server";
import {routerExportRows} from "../lib/router-export-import";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env,staff=await getStaffSession(env,request);
 return {wizard:!!staff&&hasPermission(staff,"customers.create")&&await featureEnabled(env,"migration_wizard")};
}
import { useState } from "react";
import { Link } from "react-router";

type PreviewRow = { row:number; client_code:string; username:string; name:string; billing_day:string|null; issues:string[] };
type Preview = { mode:string; total:number; ready:number; review:number; rows:PreviewRow[]; notice:string };
const aliases: Record<string,string> = {
 "C.Code":"client_code","Customer Code":"client_code","ID/IP":"username",
 "Name":"name","Client Name":"name","Mobile":"phone","Phone":"phone",
 "Ex.Date":"billing_day","Billing Date":"billing_day"
};
function parseCsv(text:string):Record<string,string>[] {
 const records:string[][]=[];let record:string[]=[],field="",quoted=false;
 for(let i=0;i<text.length;i++){const ch=text[i];
  if(ch==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else if(quoted){quoted=false;}else if(field===""){quoted=true;}else throw Error("CSV contains a quote inside an unquoted field");}
  else if(ch===","&&!quoted){record.push(field);field="";}
  else if((ch==="\n"||ch==="\r")&&!quoted){if(ch==="\r"&&text[i+1]==="\n")i++;record.push(field);field="";if(record.some(Boolean))records.push(record);record=[];}
  else field+=ch;
 }
 if(quoted)throw Error("CSV has an unclosed quoted value");
 record.push(field);if(record.some(Boolean))records.push(record);
 if(records.length<2)throw Error("CSV must contain a header and at least one customer");
 const headers=records[0].map(x=>x.replace(/^\uFEFF/,"").trim());
 const normalizedHeaders=headers.map(x=>aliases[x]||x);
 if(headers.some(x=>!x))throw Error("CSV contains an empty column header");
 if(new Set(normalizedHeaders.map(x=>x.toLowerCase())).size!==normalizedHeaders.length)throw Error("CSV contains duplicate column headers");
 for(const required of ["client_code","name","phone"]){
  if(!normalizedHeaders.includes(required))throw Error("CSV missing required column: "+required);
 }
 if(records.slice(1).some(values=>values.length!==headers.length))throw Error("CSV rows have inconsistent column counts");
 return records.slice(1).map(values=>Object.fromEntries(headers.map((header,i)=>[aliases[header]||header,values[i]?.trim()||""])));
}
export default function CustomerBulkImport() {
 const {wizard}=useLoaderData<typeof loader>();
 const [result,setResult]=useState("");
 const [rows,setRows]=useState<Record<string,string>[]>([]);
 const [preview,setPreview]=useState<Preview|null>(null);
 const [error,setError]=useState("");
 const [loading,setLoading]=useState(false);
 async function upload(file?:File){
  setError("");setPreview(null);setRows([]);
  if(!file)return;
  if(!/\.csv$/i.test(file.name)&&!(wizard&&/\.(xlsx|rsc)$/i.test(file.name))){setError("Please export Excel as UTF-8 CSV first. XLSX upload is not enabled yet.");return;}
  if(file.size>2_000_000){setError("File must be smaller than 2 MB.");return;}
  try {let data:Record<string,string>[];
   if(wizard&&/\.xlsx$/i.test(file.name)){
    const {Workbook}=await import("exceljs"),book=new Workbook();
    await book.xlsx.load(await file.arrayBuffer());const sheet=book.worksheets[0];
    if(!sheet||sheet.rowCount>501||sheet.columnCount>60)throw Error("Use a worksheet with up to 500 accounts and 60 columns.");
    const lines:string[]=[];
    sheet.eachRow(row=>{const cells:string[]=[];for(let col=1;col<=sheet.columnCount;col++){const cell=row.getCell(col);if(cell.formula)throw Error("Use values only in the import sheet.");cells.push('"'+cell.text.replaceAll('"','""')+'"');}lines.push(cells.join(","));});
    data=parseCsv(lines.join("\r\n"));
   }else if(wizard&&/\.rsc$/i.test(file.name))data=routerExportRows(await file.text());
   else data=parseCsv(await file.text());if(data.length>500)throw Error("Maximum 500 rows per preview");setRows(data);}
  catch(e){setError(e instanceof Error?e.message:"Invalid CSV");}
 }
 async function runPreview(){
  setLoading(true);setError("");setPreview(null);
  try {
   const res=await fetch("/api/customers-bulk-preview",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify({rows})});
   const data=await res.json() as Preview & {error?:string};
   if(!res.ok)throw Error(data.error||"Preview failed");
   setPreview(data);
  }catch(e){setError(e instanceof Error?e.message:"Preview failed");}
  finally{setLoading(false);}
 }
 async function importReady(){
  if(!wizard||!preview||loading)return;
  setLoading(true);let count=0;setResult("");
  try{
   for(const entry of preview.rows.filter(row=>!row.issues.length)){
    const row=rows[entry.row-1],input=Object.fromEntries(["client_code","name","username","phone","billing_day","package_id","address","email","connection_date","expire_date"].filter(k=>row[k]).map(k=>[k,row[k]]));
    const r=await fetch("/api/customers",{method:"POST",headers:{"Content-Type":"application/json","X-ERP-Migration":"1"},body:JSON.stringify(input)});
    if(!r.ok){const failed=await r.json() as {message?:string};throw Error("Row "+entry.row+": "+(failed.message||"Creation failed"));}count++;
   }
  }catch(e){setError(e instanceof Error?e.message:"Import interrupted");}
  finally{setResult(count+" customers created. Preview again before retrying.");setPreview(null);setLoading(false);}
 }
 return <main style={{maxWidth:1100,margin:"auto",padding:24,color:"#1e293b"}}>
  <Link to="/customers">← Client List</Link>
  <p><a href={"data:text/csv;charset=utf-8," + encodeURIComponent("client_code,username,name,phone,billing_day\r\n")} download="jupiterbd-customer-import-template.csv" style={{color:"#1d4ed8",fontWeight:700}}>Download CSV template (headers only)</a></p>
  <h1>Client Bulk Import — Preview</h1>
  <p>Upload a UTF-8 CSV exported from Excel. This stage checks customer codes, PPPoE IDs and billing days. It does not create clients, invoices or payments.</p>
  <section style={{background:"#fff",padding:20,border:"1px solid #dbe3ec",borderRadius:12}}>
   <label htmlFor="customer-csv" style={{fontWeight:700,display:"block",marginBottom:12}}>Choose CSV file (up to 500 rows)</label>
   <input id="customer-csv" type="file" accept={wizard?".csv,.xlsx,.rsc":".csv,text/csv"} onChange={e=>void upload(e.target.files?.[0])}/>
   <p>{rows.length} rows loaded locally.</p>
   <button type="button" disabled={!rows.length||loading} onClick={()=>void runPreview()} style={{padding:"11px 20px",border:0,borderRadius:8,background:"#21465e",color:"white",fontWeight:700,cursor:"pointer"}}>{loading?"Checking…":"Check duplicates and preview"}</button>
   {wizard&&rows.length>0&&<details><summary>Review and complete migration rows</summary>{rows.map((row,i)=><fieldset key={i}><legend>{i+1} · {row.username}</legend>
    {["client_code","name","phone","package_id"].map(k=><label key={k}>{k}<input value={row[k]||""} disabled={loading} onChange={e=>{setPreview(null);setRows(current=>current.map((v,j)=>j===i?{...v,[k]:e.target.value}:v));}}/></label>)}</fieldset>)}</details>}
   {result&&<p role="status">{result}</p>}
   {error&&<p role="alert" style={{color:"#b91c1c"}}>{error}</p>}
  </section>
  {preview&&<section style={{marginTop:20,background:"#fff",padding:20,border:"1px solid #dbe3ec",borderRadius:12}}>
   <h2>Validation result</h2>
   <p>Total: <b>{preview.total}</b> · Ready for further review: <b>{preview.ready}</b> · Needs attention: <b>{preview.review}</b></p>
   {wizard&&preview.ready>0&&<button disabled={loading} onClick={()=>void importReady()}>Import {preview.ready} reviewed accounts</button>}
   <p style={{fontWeight:700}}>Preview only — no import has been performed.</p>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:680}}>
    <thead><tr>{["Row","Customer Code","PPPoE Username","Name","Billing Day","Issues"].map(x=><th key={x} style={{padding:10,textAlign:"left",borderBottom:"2px solid #ddd"}}>{x}</th>)}</tr></thead>
    <tbody>{preview.rows.map(r=><tr key={r.row}><td style={{padding:8}}>{r.row}</td><td>{r.client_code}</td><td>{r.username}</td><td>{r.name}</td><td>{r.billing_day||"—"}</td><td style={{color:r.issues.length?"#b91c1c":"#15803d"}}>{r.issues.join("; ")||"No basic issues"}</td></tr>)}</tbody>
   </table></div>
  </section>}
 </main>;
}
