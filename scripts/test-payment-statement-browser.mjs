#!/usr/bin/env node
// Real Matching route inside the existing synthetic ERP-shell preview. All
// requests stay local; provider proof, settlement and production are absent.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import ts from "typescript";
import {buildSync} from "esbuild";

const require=createRequire(import.meta.url),repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const output=path.resolve(process.env.PAYMENT_PREVIEW_DIR||path.join(repo,"artifacts/payment-statement"));
const {buildPreview}=require("./client-roster-preview.cjs");
await buildPreview(output);
let entry=fs.readFileSync(path.join(output,"entry.jsx"),"utf8");
const additions=[];
for(const file of ["app/routes/payment-matching.tsx","app/lib/payment-statement.ts","app/lib/client-import.ts","app/lib/mfs-personal-parser.mjs"]){
 const compiled=ts.transpileModule(fs.readFileSync(path.join(repo,file),"utf8"),{fileName:file.replace(/\.mjs$/,".ts"),
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const code=compiled.replace(/require\("([^"\n]+)"\)/g,(_all,specifier)=>{
  if(!specifier.startsWith("."))return `__r(${JSON.stringify(specifier)})`;
  if(specifier.includes(".server"))return "serverBoundary";
  const base=path.resolve(repo,path.dirname(file),specifier);
  const target=[base,base+".ts",base+".tsx",base+".mjs"].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
  assert.ok(target,"Resolve fixture dependency "+specifier);return `__r(${JSON.stringify(path.relative(repo,target).split(path.sep).join("/"))})`;
 });
 additions.push(`modules[${JSON.stringify(file)}]=(module,exports)=>{${code}};`);
}
assert.match(entry,/const Route=/);assert.match(entry,/const routePath=/);assert.match(entry,/ReactDOMClient\.createRoot\(document\)/);
entry="const paymentNativeFetch=window.fetch.bind(window);\n"+entry.replace("const Route=","const ExistingRoute=")
 .replace("const routePath=",'const routePath="/billing/payment-matching";const inheritedFixtureRoutePath=');
entry=entry.replace("ReactDOMClient.createRoot(document)",`${additions.join("\n")}
routeLocation.pathname="/billing/payment-matching";
const inheritedFixtureFetch=window.fetch;
window.fetch=(url,options)=>String(url).startsWith("/api/unmatched-payments")||String(url).startsWith("/api/payment-reassignment-approvals")?paymentNativeFetch(url,options):inheritedFixtureFetch(url,options);
const PaymentRoute=__r("app/routes/payment-matching.tsx").default;
const Route=()=>React.createElement(DataContext.Provider,{value:{canPreviewStatement:search.get("permissions")!=="denied"}},React.createElement(PaymentRoute));
ReactDOMClient.createRoot(document)`);
fs.writeFileSync(path.join(output,"entry.jsx"),entry);
buildSync({entryPoints:[path.join(output,"entry.jsx")],bundle:true,outfile:path.join(output,"app.js"),platform:"browser",format:"iife",
 target:"chrome120",nodePaths:[path.join(repo,"node_modules")],define:{"process.env.NODE_ENV":"\"development\""},logLevel:"error"});

const malicious='<img src=x onerror="window.statementInjected=true">';
const statuses=["exact_reference","reference_review","reference_review","phone_review","unmatched","invalid","ambiguous_reference","duplicate_recorded","duplicate_file","gateway_denied","exact_reference"];
const references=["7190","Id 313 >> 313","Id no 522 Age 120tk pathano hoise","",malicious,"INVALID","COLLISION","7190","7190","7190","NBQP312"];
const csv="Trxn.ID,FromWallet,Amount,Ref/CCode,ForType\n"+references.map((reference,i)=>
 ["VISUAL"+String(i+1).padStart(3,"0"),"01700000001",i?"525":"1050",reference,"BKASH_PAYBILL"].map(value=>'"'+String(value).replaceAll('"','""')+'"').join(",")).join("\n");
const rows=statuses.map((status,i)=>({rowNumber:i+1,status,errors:status==="invalid"?["Use a positive BDT amount with at most two decimal places."]:[],
 row:status==="invalid"?null:{rowNumber:i+1,transactionId:"VISUAL"+String(i+1).padStart(3,"0"),provider:"bkash",channel:"BKASH_PAYBILL",amountMinor:i?52500:105000,currency:"BDT",reference:references[i],payerPhone:"01700000001"},
 ...(["exact_reference","reference_review","phone_review"].includes(status)?{customerId:i+7,customerCode:i?"CLIENT-"+(i+7):"CURRENT-7",...(status==="reference_review"?{hint:i===1?"313":"522"}:{})}:{}),
 ...(i===0?{allocation:{allocations:[{invoiceId:100,invoiceNumber:"INV-OLD",amountMinor:52500,remainingMinor:0},{invoiceId:101,invoiceNumber:"INV-NEW",amountMinor:52500,remainingMinor:0}],unallocatedMinor:0}}:{}),
}));
const requests=[],serverErrors=[];
const server=http.createServer(async(request,response)=>{
 try{
  const url=new URL(request.url,"http://localhost");
  if(url.pathname==="/api/unmatched-payments"&&request.method==="POST"){
   let raw="";for await(const chunk of request){raw+=chunk;assert.ok(raw.length<=262144,"Bounded browser request");}
   const body=JSON.parse(raw);requests.push({method:request.method,path:url.pathname,...body});
   assert.equal(body.intent,"preview_statement","Browser must never post a payment");
   if(body.csv==="fixture-invalid"){
    response.writeHead(400,{"Content-Type":"application/json","Cache-Control":"no-store"});response.end(JSON.stringify({success:false,error:"Invalid quote in CSV."}));return;
   }
   assert.equal(body.csv,csv,"CSV source preserved");assert.ok([1,2].includes(body.page));
   response.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
   response.end(JSON.stringify({success:true,preview:{mode:"preview_only",verified:false,page:body.page,pages:2,pageSize:10,totalRows:11,
    rows:rows.slice((body.page-1)*10,body.page*10),message:"Synthetic read-only preview."}}));return;
  }
  if(url.pathname==="/api/unmatched-payments"||url.pathname==="/api/payment-reassignment-approvals"){
   assert.equal(request.method,"GET");response.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});response.end(JSON.stringify({success:true,data:[]}));return;
  }
  const root=["/","/index.html","/app.js"].includes(url.pathname)?output:path.join(repo,"public");
  const file=path.resolve(root,url.pathname==="/"?"index.html":url.pathname.slice(1));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){response.writeHead(404);response.end("No fixture asset");return;}
  response.writeHead(200,{"Content-Type":file.endsWith(".js")?"application/javascript":file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":file.endsWith(".svg")?"image/svg+xml":"application/octet-stream","Cache-Control":"no-store"});fs.createReadStream(file).pipe(response);
 }catch(error){serverErrors.push(error);response.writeHead(500);response.end("Fixture assertion failed");}
});
let browser;
try{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin="http://127.0.0.1:"+server.address().port;
 let playwright;try{playwright=require("playwright");}catch{
  assert.ok(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,"Install the provisioned Playwright runtime or set CODEX_PRIMARY_RUNTIME_NODE_MODULES");
  playwright=require(path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,"playwright"));
 }
 browser=await playwright.chromium.launch({headless:true,...(process.env.BROWSER_BIN?{executablePath:process.env.BROWSER_BIN}:{})});
 const page=await browser.newPage(),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 await page.route("**/*",route=>new URL(route.request().url()).origin===origin||route.request().url().startsWith("data:")?route.continue():route.abort());
 const upload=page.locator('[data-field-key="payment-statement-csv"]'),check=page.locator('[data-field-key="payment-statement-check"]');
 for(const width of [360,390,412,1280,1440,1536])for(const theme of ["light","dark"]){
  await page.setViewportSize({width,height:1000});await page.goto(origin+"/?theme="+theme,{waitUntil:"networkidle"});
  await upload.waitFor();assert.equal(await check.isDisabled(),true);
  await upload.setInputFiles({name:"merchant-synthetic.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
  await check.click();await page.getByText("Verification pending · no payment recorded",{exact:false}).waitFor();
  assert.equal(await page.locator('[data-section-key="payment-statement-preview"] article').count(),10);
  await page.getByText("Oldest invoice allocation preview",{exact:true}).click();
  await page.getByText("INV-OLD",{exact:false}).waitFor();await page.getByText("INV-NEW",{exact:false}).waitFor();
  await page.getByText("Each row previews current invoice balances independently. Other rows in this file do not reserve amounts.",{exact:true}).waitFor();
  const geometry=await page.locator('[data-section-key="payment-statement-preview"]').evaluate(element=>{
   const rect=element.getBoundingClientRect();return {left:rect.left,right:rect.right,width:innerWidth,scroll:element.scrollWidth,client:element.clientWidth,document:document.documentElement.scrollWidth,
    controls:[...element.querySelectorAll("input,button,summary")].map(control=>{const box=control.getBoundingClientRect();return {left:box.left,right:box.right};})};
  });
  assert.ok(geometry.left>=-1&&geometry.right<=width+1&&geometry.scroll<=geometry.client+1,JSON.stringify({width,theme,geometry}));
  assert.ok(geometry.controls.every(control=>control.left>=-1&&control.right<=width+1),"Statement controls fit viewport");
  assert.equal(await page.evaluate(()=>!!window.statementInjected),false,"Source CSV is text, never HTML");
  await page.screenshot({path:path.join(output,`payment-${width}-${theme}.png`),fullPage:true});
  await page.getByRole("button",{name:"Next",exact:true}).click();await page.getByText("VISUAL011",{exact:false}).waitFor();
  assert.equal(await page.locator('[data-section-key="payment-statement-preview"] article').count(),1);
  assert.equal(await page.getByRole("button",{name:"Next",exact:true}).isDisabled(),true);
  await page.getByRole("button",{name:"Previous",exact:true}).click();await page.getByText("VISUAL001",{exact:false}).waitFor();
 }
 const beforeOversize=requests.length;
 await upload.setInputFiles({name:"oversized.csv",mimeType:"text/csv",buffer:Buffer.alloc(131073,65)});
 await page.getByRole("alert").filter({hasText:"Upload a CSV no larger than 128 KiB."}).waitFor();
 assert.equal(await check.isDisabled(),true);assert.equal(requests.length,beforeOversize);
 assert.equal(await page.locator('[data-section-key="payment-statement-preview"] article').count(),0);
 await upload.setInputFiles({name:"invalid.csv",mimeType:"text/csv",buffer:Buffer.from("fixture-invalid")});await check.click();
 await page.getByRole("alert").filter({hasText:"Invalid quote in CSV."}).waitFor();
 await page.goto(origin+"/?permissions=denied",{waitUntil:"networkidle"});
 assert.equal(await upload.count(),0);assert.equal(await page.locator('[data-section-key="payment-statement-preview"]').count(),0);
 await page.getByText("Unmatched Receipts",{exact:true}).waitFor();
 assert.deepEqual(errors,[]);assert.deepEqual(serverErrors,[]);
 assert.ok(requests.length===37&&requests.every(request=>request.intent==="preview_statement"),"Only the expected preview requests are sent");
 console.log("PASS payment browser: actual Matching route + existing ERP shell; 6 widths × Normal/Dark; CSV upload; oldest-invoice disclosure; pagination; escaped source text; size/error handling; permission-hidden panel; local preview requests only.");
 console.log("Screenshots: "+output);
}finally{
 if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));
}
