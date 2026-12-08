#!/usr/bin/env node
// Actual Settings route/components in the existing ERP-shell preview. Loader
// data and router context are synthetic; Form submissions are captured only.
// No server action, database, merchant or physical router is executed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import ts from "typescript";
import {buildSync} from "esbuild";

const require=createRequire(import.meta.url),repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const output=path.resolve(process.env.EXPIRED_ACCESS_PREVIEW_DIR||path.join(repo,"artifacts/expired-access"));
const networkGuide={list:"expired-clients",probe:"192.0.2.20",incoming:"80",listener:"192.0.2.21",port:"8080"};
const networkSnapshot=JSON.stringify(networkGuide);
await require("./client-roster-preview.cjs").buildPreview(output);
let entry=fs.readFileSync(path.join(output,"entry.jsx"),"utf8");
const modules=new Map(),styles=[],sourcePins={};
function gather(file){
 const id=path.relative(repo,file).split(path.sep).join("/");
 if(modules.has(id))return id;
 const source=fs.readFileSync(file,"utf8");
 sourcePins[id]=createHash("sha256").update(source.replaceAll("\r\n","\n")).digest("hex");
 if(file.endsWith(".css")){styles.push(source);modules.set(id,"module.exports={};");return id;}
 modules.set(id,"");
 const compiled=ts.transpileModule(source,{fileName:file,reportDiagnostics:true,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}});
 assert.equal(compiled.diagnostics?.length||0,0,"Valid actual UI source: "+id);
 const code=compiled.outputText.replace(/require\("([^"\n]+)"\)/g,(_all,specifier)=>{
  if(!specifier.startsWith("."))return `__r(${JSON.stringify(specifier)})`;
  if(specifier.includes(".server"))return "serverBoundary";
  const base=path.resolve(path.dirname(file),specifier);
  const target=[base,base+".ts",base+".tsx",base+".mjs"].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
  assert.ok(target&&target.startsWith(repo+path.sep),"Resolve actual UI dependency: "+specifier);
  return `__r(${JSON.stringify(gather(target))})`;
 });
 modules.set(id,code);return id;
}
const routeId=gather(path.join(repo,"app/routes/settings.expired-access.tsx"));
for(const file of ["app/root.tsx","scripts/client-roster-preview.cjs","scripts/fixtures/client-roster-preview.js"])
 sourcePins[file]=createHash("sha256").update(fs.readFileSync(path.join(repo,file),"utf8").replaceAll("\r\n","\n")).digest("hex");
assert.match(entry,/const Route=/);assert.match(entry,/const routePath=/);assert.match(entry,/ReactDOMClient\.createRoot\(document\)/);
entry=entry.replace("const Route=","const ExistingRoute=")
 .replace("const routePath=",'const routePath="/settings/expired-access";const inheritedFixtureRoutePath=');
const additions=[...modules].map(([id,code])=>`modules[${JSON.stringify(id)}]=(module,exports)=>{${code}};`).join("\n");
entry=entry.replace("ReactDOMClient.createRoot(document)",`${additions}
routeLocation.pathname="/settings/expired-access";
window.__expiredFormRequests=[];
document.addEventListener("submit",event=>{
 event.preventDefault();
 const form=event.target;
 if(!(form instanceof HTMLFormElement))throw Error("Unexpected fixture submit target");
 window.__expiredFormRequests.push(Object.fromEntries(new FormData(form,event.submitter)));
},true);
const ExpiredSettingsRoute=__r(${JSON.stringify(routeId)}).default;
function expiredFixture(){
 const scenario=search.get("case")||"enabled",off=scenario==="off";
 const template=__r("app/lib/expired-portal.ts").defaultTemplate();
 Object.assign(template.identity,{name:"Fixture ISP",tagline:"Synthetic settings preview",domain:"billing.example.test"});
 Object.assign(template.blocks[0],{en:"Bill Due",bn:"বিল বাকি আছে"});
 return {redirect:true,lookup:true,landing:"https://billing.example.test/internet-expired",merchants:[],bindings:{radius:false,hotspot:false},
  editor:{scope:"tenant",revision:3,global:true,choices:[],requests:[],network:${JSON.stringify(networkGuide)},template},
  profiles:[{id:1,name:"Fixture Router A",profile_name:"expired-a",remote_address:"pool-a"},{id:1,name:"Fixture Router A",profile_name:"expired-a-slow",remote_address:"pool-a-slow"},{id:2,name:"Fixture Router B",profile_name:"expired-b",remote_address:"pool-b"}],
  saved:[{router_id:1,profile_name:"expired-a",pool_name:"pool-a",radius_enabled:0,hotspot_enabled:0},{router_id:2,profile_name:"expired-b",pool_name:"pool-b",radius_enabled:0,hotspot_enabled:0}],
  automation:{ready:scenario!=="migration-missing",canConfigure:scenario!=="permission-denied",networkSnapshot:${JSON.stringify(networkSnapshot)},controls:scenario==="migration-missing"?[]:[
   {router_id:1,enabled:off?0:1,revision:7,profile_name:"expired-a",pool_name:"pool-a",queued_count:off?0:2,restricted_count:3,restoring_count:off?2:1,review_count:4},
   {router_id:2,enabled:0,revision:12,profile_name:"expired-b",pool_name:"pool-b",queued_count:0,restricted_count:0,restoring_count:1,review_count:2},
   {router_id:99,enabled:off?0:1,revision:9,profile_name:"expired-retired",pool_name:"pool-retired",queued_count:0,restricted_count:1,restoring_count:0,review_count:1}
  ]}
 };
}
function Route(){
 const [value,setValue]=React.useState(expiredFixture);
 window.__expiredRevalidate=(routerId,patch)=>setValue(current=>({...current,automation:{...current.automation,controls:current.automation.controls.map(control=>control.router_id===routerId?{...control,...patch}:control)}}));
 window.__expiredRevalidateSaved=(routerId,patch)=>setValue(current=>({...current,saved:current.saved.map(policy=>policy.router_id===routerId?{...policy,...patch}:policy)}));
 window.__expiredRevalidateNetwork=networkSnapshot=>setValue(current=>({...current,automation:{...current.automation,networkSnapshot}}));
 return React.createElement(DataContext.Provider,{value},React.createElement(React.Fragment,null,React.createElement("style",null,${JSON.stringify(styles.join("\n"))}),React.createElement(ExpiredSettingsRoute)));
}
ReactDOMClient.createRoot(document)`);
fs.writeFileSync(path.join(output,"entry.jsx"),entry);
buildSync({entryPoints:[path.join(output,"entry.jsx")],bundle:true,outfile:path.join(output,"app.js"),platform:"browser",format:"iife",
 target:"chrome120",nodePaths:[path.join(repo,"node_modules")],define:{"process.env.NODE_ENV":"\"development\""},logLevel:"error"});

const serverErrors=[],requests=[];
const server=http.createServer((request,response)=>{
 try{
  requests.push({method:request.method,url:request.url});
  assert.equal(request.method,"GET","Visual fixture must not send a server mutation");
  const url=new URL(request.url,"http://localhost"),assetRoot=["/","/index.html","/app.js"].includes(url.pathname)?output:path.join(repo,"public");
  const file=path.resolve(assetRoot,url.pathname==="/"?"index.html":url.pathname.slice(1));
  if(!file.startsWith(assetRoot+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){response.writeHead(404);response.end("No fixture asset");return;}
  response.writeHead(200,{"Content-Type":file.endsWith(".js")?"application/javascript":file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":file.endsWith(".svg")?"image/svg+xml":"application/octet-stream","Cache-Control":"no-store"});
  fs.createReadStream(file).pipe(response);
 }catch(error){serverErrors.push(error.message);response.writeHead(500);response.end("Fixture assertion failed");}
});
let browser;
const cases=[];
try{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin="http://127.0.0.1:"+server.address().port;
 let playwright;try{playwright=require("playwright");}catch{
  assert.ok(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,"Use the provisioned Playwright runtime");
  playwright=require(path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,"playwright"));
 }
 const executablePath=[process.env.BROWSER_BIN,playwright.chromium.executablePath(),"/usr/bin/chromium","/usr/bin/chromium-browser","/usr/bin/google-chrome"].find(file=>file&&fs.existsSync(file)&&spawnSync(file,["--version"],{encoding:"utf8",timeout:5000}).status===0);
 assert.ok(executablePath,"Set BROWSER_BIN to an installed Chromium; this test does not download a browser");
 browser=await playwright.chromium.launch({headless:true,executablePath,args:["--no-sandbox"]});
 const page=await browser.newPage(),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 await page.route("**/*",route=>new URL(route.request().url()).origin===origin||route.request().url().startsWith("data:")?route.continue():route.abort());
 const access=()=>page.locator('form:has(input[name="op"][value="access"])');
 const automatic=()=>page.locator('form:has(input[name="op"][value="automation"]):has(input[name="enabled"])');
 const status=()=>page.getByRole("region",{name:"Expired profile execution status",exact:true});
 const formValues=form=>form.evaluate(element=>Object.fromEntries(new FormData(element)));
 for(const width of [1440,390])for(const theme of ["light","dark"])for(const scenario of ["enabled","off","migration-missing","permission-denied"]){
  const label=`${scenario}-${width}-${theme}`;
  await page.setViewportSize({width,height:1000});
  await page.goto(origin+"/?theme="+theme+"&case="+scenario,{waitUntil:"networkidle"});
  await page.getByRole("heading",{name:"Automatic expired profile",exact:true}).waitFor();
  await page.locator('.j-shell[data-theme="'+theme+'"]').waitFor();
  assert.deepEqual(await access().locator('select[name="router"] option').allTextContents(),["Fixture Router A","Fixture Router B"]);
  assert.equal(await access().locator('select[name="profile"]').inputValue(),"expired-a");
  assert.equal(await access().locator('select[name="pool"]').inputValue(),"pool-a");
  assert.equal(await access().locator('input[name="radius"]').isDisabled(),true);
  assert.equal(await access().locator('input[name="hotspot"]').isDisabled(),true);
  const geometry=await page.locator("main.support-workspace").evaluate(element=>{
   const box=element.getBoundingClientRect();return {left:box.left,right:box.right,width:innerWidth,scroll:element.scrollWidth,client:element.clientWidth,document:document.documentElement.scrollWidth,
    controls:[...element.querySelectorAll('input:not([type="hidden"]),select,button')].map(control=>{const r=control.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width};})};
  });
  await page.screenshot({path:path.join(output,`expired-access-${label}.png`),fullPage:true});
  assert.ok(geometry.left>=-1&&geometry.right<=width+1&&geometry.scroll<=geometry.client+1&&geometry.document<=width+1,"Actual route overflow: "+JSON.stringify({label,geometry}));
  assert.ok(geometry.controls.every(control=>control.left>=-1&&control.right<=width+1),"Actual form controls overflow: "+label);
  if(scenario==="migration-missing"){
   assert.equal(await automatic().count(),0);assert.equal(await status().count(),0);
   await page.getByText("The reviewed expired-profile database update is required before enabling this option.",{exact:true}).waitFor();
  }else if(scenario==="permission-denied"){
   assert.equal(await automatic().count(),0);assert.equal(await status().locator("form").count(),0);
   await page.getByText("MikroTik management permission is required to change automatic profile control.",{exact:true}).waitFor();
   assert.equal(await status().locator(":scope > div").count(),3);
  }else{
   assert.equal(await automatic().count(),1);
   assert.equal(await automatic().locator('input[name="enabled"]').isChecked(),scenario==="enabled");
   assert.equal(await automatic().locator('input[name="network_reviewed"]').isChecked(),false);
   const initial=await formValues(automatic());
   assert.deepEqual(initial,{op:"automation",router:"1",profile:"expired-a",pool:"pool-a",revision:"7",network_snapshot:networkSnapshot,...(scenario==="enabled"?{enabled:"on"}:{})});
   assert.equal(await status().locator(":scope > div").count(),3);
   assert.match(await status().innerText(),scenario==="enabled"?/Pending: 2 · Router confirmed expired profile: 3 · Restoring: 1 · Needs review: 4/:/Pending: 0 · Router confirmed expired profile: 3 · Restoring: 2 · Needs review: 4/);
   if(scenario==="enabled"){
    const recovery=status().locator('form:has(input[name="router"][value="99"])');
    assert.equal(await recovery.count(),1,"Unavailable router retains deactivation form");
    assert.deepEqual(await formValues(recovery),{op:"automation",router:"99",profile:"expired-retired",pool:"pool-retired",revision:"9"});
    await recovery.getByRole("button",{name:"Turn off automation for this router",exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.__expiredFormRequests.at(-1)),{op:"automation",router:"99",profile:"expired-retired",pool:"pool-retired",revision:"9"});
   }else assert.equal(await status().locator("form").count(),0);
   await access().locator('select[name="profile"]').selectOption("expired-a-slow");
   assert.equal(await access().locator('select[name="pool"]').inputValue(),"pool-a-slow");
   assert.equal((await formValues(automatic())).pool,"pool-a","Unsaved selector must not change automation's saved policy identity");
   await automatic().locator('input[name="network_reviewed"]').check();
   await access().locator('select[name="router"]').selectOption("2");
   assert.equal(await automatic().locator('input[name="network_reviewed"]').isChecked(),false,"Router switch resets review acknowledgement");
   assert.equal(await automatic().locator('input[name="enabled"]').isChecked(),false);
   assert.deepEqual(await formValues(automatic()),{op:"automation",router:"2",profile:"expired-b",pool:"pool-b",revision:"12",network_snapshot:networkSnapshot});
   await automatic().locator('input[name="enabled"]').check();await automatic().locator('input[name="network_reviewed"]').check();
   await automatic().getByRole("button",{name:"Save automatic profile control",exact:true}).click();
   assert.deepEqual(await page.evaluate(()=>window.__expiredFormRequests.at(-1)),{op:"automation",router:"2",profile:"expired-b",pool:"pool-b",revision:"12",network_snapshot:networkSnapshot,enabled:"on",network_reviewed:"on"});
   await access().locator('select[name="router"]').selectOption("1");
   await automatic().locator('input[name="network_reviewed"]').check();
   await page.evaluate(()=>window.__expiredRevalidate(1,{revision:8,enabled:0}));
   await page.waitForFunction(()=>document.querySelector('form:has(input[name="enabled"]) input[name="revision"]')?.value==="8");
   assert.equal(await automatic().locator('input[name="enabled"]').isChecked(),false);
   assert.equal(await automatic().locator('input[name="network_reviewed"]').isChecked(),false,"New revision remounts and clears stale confirmation");
   assert.deepEqual(await formValues(automatic()),{op:"automation",router:"1",profile:"expired-a",pool:"pool-a",revision:"8",network_snapshot:networkSnapshot});
   await automatic().getByRole("button",{name:"Save automatic profile control",exact:true}).click();
   assert.deepEqual(await page.evaluate(()=>window.__expiredFormRequests.at(-1)),{op:"automation",router:"1",profile:"expired-a",pool:"pool-a",revision:"8",network_snapshot:networkSnapshot});
   await automatic().locator('input[name="network_reviewed"]').check();
   await page.evaluate(()=>window.__expiredRevalidateSaved(1,{profile_name:"expired-a-slow"}));
   await page.waitForFunction(()=>document.querySelector('form:has(input[name="enabled"]) input[name="profile"]')?.value==="expired-a-slow");
   assert.equal(await automatic().locator('input[name="network_reviewed"]').isChecked(),false,"Saved profile change clears confirmation without a revision change");
   assert.deepEqual(await formValues(automatic()),{op:"automation",router:"1",profile:"expired-a-slow",pool:"pool-a",revision:"8",network_snapshot:networkSnapshot});
   await automatic().locator('input[name="network_reviewed"]').check();
   await page.evaluate(()=>window.__expiredRevalidateSaved(1,{pool_name:"pool-a-slow"}));
   await page.waitForFunction(()=>document.querySelector('form:has(input[name="enabled"]) input[name="pool"]')?.value==="pool-a-slow");
   assert.equal(await automatic().locator('input[name="network_reviewed"]').isChecked(),false,"Saved pool change clears confirmation without a revision change");
   assert.deepEqual(await formValues(automatic()),{op:"automation",router:"1",profile:"expired-a-slow",pool:"pool-a-slow",revision:"8",network_snapshot:networkSnapshot});
   await automatic().locator('input[name="network_reviewed"]').check();
   const changedNetworkSnapshot=JSON.stringify({...networkGuide,port:"8081"},null,2);
   await page.evaluate(snapshot=>window.__expiredRevalidateNetwork(snapshot),changedNetworkSnapshot);
   await page.waitForFunction(snapshot=>document.querySelector('form:has(input[name="enabled"]) input[name="network_snapshot"]')?.value===snapshot,changedNetworkSnapshot);
   assert.equal(await automatic().locator('input[name="network_reviewed"]').isChecked(),false,"Changed raw network snapshot clears confirmation without a revision change");
   assert.deepEqual(await formValues(automatic()),{op:"automation",router:"1",profile:"expired-a-slow",pool:"pool-a-slow",revision:"8",network_snapshot:changedNetworkSnapshot});
   await automatic().locator('input[name="enabled"]').check();await automatic().locator('input[name="network_reviewed"]').check();
   await automatic().getByRole("button",{name:"Save automatic profile control",exact:true}).click();
   assert.deepEqual(await page.evaluate(()=>window.__expiredFormRequests.at(-1)),{op:"automation",router:"1",profile:"expired-a-slow",pool:"pool-a-slow",revision:"8",network_snapshot:changedNetworkSnapshot,enabled:"on",network_reviewed:"on"});
  }
  assert.deepEqual(errors,[],"Actual rendered route errors");
  cases.push({scenario,width,theme,document_width:geometry.document,submissions_captured_only:await page.evaluate(()=>window.__expiredFormRequests.length)});
  console.log("PASS actual expired settings browser: "+label);
 }
 assert.deepEqual(serverErrors,[]);assert.ok(requests.every(request=>request.method==="GET"&&!request.url.startsWith("/api/")));
 fs.writeFileSync(path.join(output,"verification.json"),JSON.stringify({synthetic:true,actual_route:routeId,sourcePins,cases,server_mutations:0,provider_calls:0,router_execution:false},null,2)+"\n");
 console.log("PASS actual Settings route + ERP shell: 1440/390 Light/Dark, enabled/OFF/missing-migration/permission-hidden UI, exact form identity/revision, status counts and unavailable-router deactivation. No server mutation or physical router acceptance.");
 console.log("Screenshots: "+output);
}finally{
 if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));
}
