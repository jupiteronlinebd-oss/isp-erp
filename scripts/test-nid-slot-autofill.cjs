const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const {build} = require("esbuild");
const {chromium} = require(process.env.PLAYWRIGHT_PACKAGE || "playwright");

const repo = path.resolve(__dirname, "..");
const realOcr=process.env.REAL_OCR==="1";
const mock = `
export async function createWorker(_language,_engine,options){
 if (options.workerPath !== '/ocr/worker.min.js' || options.langPath !== '/ocr' || options.corePath !== '/ocr') throw Error('OCR assets must be same-origin');
 return { async recognize(file) {
   if (!file.name || file.name === 'blurry.png') return {data:{text:'National ID\\nName: No Guess',confidence:10}};
   if (file.name === 'slow.png') {window.__startedScan=true;await new Promise(resolve=>setTimeout(resolve,700));}
   if (file.name === 'reverse.png') return {data:{text:'Election Commission\\nঠিকানা: পরীক্ষার ঠিকানা',confidence:96}};
   return {data:{text:'National ID\\nName: Test Reader\\nনাম: পরীক্ষার নাম\\nFather: Test Parent\\nMother: Not Writable\\nDate of Birth: 1 Jan 2000\\nID No: 1234567890',confidence:96}};
 },async terminate(){}};
}`;
const app = `
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import CustomerNidDocuments from './app/components/CustomerNidDocuments';
import {readNidSlotText} from './app/lib/nid-slot-ocr.client';
window.readNidSlotText=readNidSlotText;
function Form(){
 const [dob,setDob]=useState(''), [front,setFront]=useState(false), [back,setBack]=useState(false);
 const edit=location.search.includes('edit');
 return <form onSubmit={event=>event.preventDefault()}>
   <input name="name" defaultValue={edit?'Saved Name':''}/>
   <input name="name_bn"/>
   <input name="father_name"/>
   <input name="mother_name" disabled/>
   <input type="date" name="date_of_birth" value={dob} onChange={e=>setDob(e.target.value)}/>
   <output data-dob>{dob}</output>
   <input name="nid_number"/>
   <textarea name="permanent_address"/>
   <CustomerNidDocuments compact side="front" onScanBusyChange={setFront} lockedAutoFillFields={edit?['nid_number']:[]}/>
   <CustomerNidDocuments compact side="back" onScanBusyChange={setBack}/>
   <button disabled={front||back}>Save</button>
 </form>;
}
createRoot(document.getElementById('root')).render(<Form/>);
`;

(async()=>{
 const bundle = await build({stdin:{contents:app,resolveDir:repo,loader:"tsx"},bundle:true,write:false,outfile:"app.js",jsx:"automatic",plugins:realOcr?[]:[{
  name:"fixture-recognizer",setup(b){
   b.onResolve({filter:/^tesseract\.js$/},()=>({path:"synthetic-ocr",namespace:"fixture"}));
   b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:mock,loader:"js"}));
  },
 }]});
 // The shared customer fields can also emit styles. Serve both assets from
 // the in-memory fixture and never assume a particular esbuild file order.
 const assets=new Map(bundle.outputFiles.map(file=>["/"+path.basename(file.path),file.contents]));
 assert.ok(assets.has("/app.js"));
 const styles=assets.has("/app.css")?'<link rel="stylesheet" href="/app.css">':'';
 const server=http.createServer((req,res)=>{
  if(assets.has(req.url)){res.setHeader("Content-Type",req.url.endsWith(".css")?"text/css; charset=utf-8":"application/javascript; charset=utf-8");res.end(assets.get(req.url));}
  else if(realOcr && /^\/ocr\/[a-zA-Z0-9._-]+$/.test(req.url)){
   const asset=path.join(repo,"public",req.url);
   if(!fs.existsSync(asset)){res.statusCode=404;res.end();return;}
   res.setHeader("Content-Type",req.url.endsWith(".js")?"application/javascript":req.url.endsWith(".wasm")?"application/wasm":"application/octet-stream");
   fs.createReadStream(asset).pipe(res);
  } else{res.setHeader("Content-Type","text/html; charset=utf-8");res.end('<!doctype html><meta charset="utf-8">'+styles+'<div id="root"></div><script src="/app.js"></script>');}
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port;
 let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const page=await browser.newPage({viewport:{width:360,height:780}});
  page.setDefaultTimeout(7000);
  await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));
  const unexpected=[];
  await page.route("**/*",r=>{if(new URL(r.request().url()).origin===origin)return r.continue();unexpected.push(r.request().url());return r.abort();});
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  const field=name=>page.locator(`[name="${name}"]`);
  const result=()=>page.getByText("Readable details filled. Review them before saving.");
  await page.goto(origin);
  const samplePng=async lines=>Buffer.from((await page.evaluate(lines=>{
   const canvas=document.createElement("canvas");canvas.width=1200;canvas.height=600;
   const ctx=canvas.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);
   ctx.fillStyle="black";ctx.font="44px sans-serif";
   lines.forEach((line,index)=>ctx.fillText(line,48,65+index*67));
   return canvas.toDataURL("image/png").split(",")[1];
  },lines)),"base64");
  const front=await samplePng(["National Identity Card","Name: Test Reader","Date of Birth: 1 Jan 2000","ID No: 1234567890"]);
  const back=await samplePng(["Election Commission","Address: Synthetic Test Avenue"]);
  const upload=(slot,name,buffer=front)=>field(slot).setInputFiles({name,mimeType:"image/png",buffer});
  if(realOcr){
   await upload("nid_photo","front.png");
   await result().waitFor({timeout:45000});
   assert.equal(await field("name").inputValue(),"Test Reader");
   assert.equal(await field("nid_number").inputValue(),"1234567890");
   assert.equal(await page.locator("[data-dob]").textContent(),"2000-01-01");
   await upload("nid_back_photo","reverse.png",back);
   await result().nth(1).waitFor({timeout:45000});
   assert.equal(await field("permanent_address").inputValue(),"Synthetic Test Avenue");
   assert.deepEqual(unexpected,[]);
   assert.deepEqual(errors,[]);
   console.log("PASS real same-origin Tesseract OCR of two fabricated images through the hydrated Front/Back fields; no real identification document used.");
   return;
  }
  await field("father_name").fill("Staff-entered parent");
  await upload("nid_photo","front.png");
  await result().waitFor();
  assert.equal(await field("name").inputValue(),"Test Reader");
  assert.equal(await field("name_bn").inputValue(),"পরীক্ষার নাম");
  assert.equal(await field("father_name").inputValue(),"Staff-entered parent");
  assert.equal(await field("mother_name").inputValue(),"");
  assert.equal(await field("nid_number").inputValue(),"1234567890");
  assert.equal(await page.locator("[data-dob]").textContent(),"2000-01-01","React-controlled date received autofill event");
  await upload("nid_back_photo","reverse.png");
  await result().nth(1).waitFor();
  assert.match(await field("permanent_address").inputValue(),/পরীক্ষার/);
  assert.equal(await field("nid_back_photo").evaluate(el=>el.files[0].name),"reverse.png");
  await field("name").fill("Reviewed Name");
  await upload("nid_photo","blurry.png");
  await page.getByText("No reliable details for blank fields. Enter them manually if needed.").waitFor();
  assert.equal(await field("name").inputValue(),"Reviewed Name");
  assert.equal(await field("nid_number").inputValue(),"","Previous unreviewed value was cleared");
  assert.equal(await page.locator("[data-dob]").textContent(),"");
  assert.match(await field("permanent_address").inputValue(),/পরীক্ষার/,"Front replacement does not clear Back fields");
  await upload("nid_photo","slow.png");
  await page.getByText("Reading the NID image…").waitFor();
  await page.waitForFunction(()=>window.__startedScan===true);
  assert.equal(await page.getByRole("button",{name:"Save"}).isDisabled(),true);
  await field("nid_photo").locator("..").getByRole("button",{name:"Clear selection"}).click();
  await page.waitForTimeout(900);
  assert.equal(await field("nid_number").inputValue(),"","Cancelled image cannot apply stale result");
  assert.equal(await page.getByRole("button",{name:"Save"}).isDisabled(),false);
  await page.goto(origin+"/?edit=1");
  await upload("nid_photo","front.png");
  await result().waitFor();
  assert.equal(await field("name").inputValue(),"Saved Name");
  assert.equal(await field("nid_number").inputValue(),"","Edit never auto-replaces the concealed saved ID");
  assert.deepEqual(await page.evaluate(()=>window.readNidSlotText("Passport\\nPassport No: Z1234567\\nName: Wrong Type",99,"front")),{});
  assert.deepEqual(await page.evaluate(()=>window.readNidSlotText("Address: Not an identified NID Back",99,"back")),{});
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(errors,[]);
  console.log("PASS hydrated NID Front/Back input selection, controlled DOB, direct autofill, blank-only protection, locked saved ID, low confidence, cancellation, edit retention and same-origin OCR setup (mock recognition).");
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});
