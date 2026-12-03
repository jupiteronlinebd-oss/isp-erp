// Actual application components, published shell and browser hooks; fixture-only
// HTTP origin and all external requests blocked. No production credentials/data.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),http=require("node:http"),os=require("node:os");
const {chromium}=require("playwright"),{buildPreview}=require("./client-roster-preview.cjs");
const root=path.resolve(__dirname,".."),output=path.join(root,"docs/phase2-client-workspace-preview");
// The existing shell imports this stylesheet. Fulfill it locally with inert CSS;
// no font request leaves the fixture, and every unexpected external URL fails.
const fixtureFontStylesheet="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Hind+Siliguri:wght@400;500;600;700&display=swap";
const buildDirectory=fs.mkdtempSync(path.join(os.tmpdir(),"jos-phase2-clients-"));
async function main(){
 await buildPreview(buildDirectory);fs.mkdirSync(output,{recursive:true});
 const server=http.createServer((request,response)=>{
  const pathname=new URL(request.url,"http://fixture.invalid").pathname;
  const requested=pathname==="/"?path.join(buildDirectory,"index.html"):pathname==="/app.js"?path.join(buildDirectory,"app.js"):pathname.startsWith("/fonts/")?path.resolve(root,"public",pathname.slice(1)):null;
  if(!requested||!requested.startsWith(root+path.sep)&&!requested.startsWith(buildDirectory+path.sep)||!fs.existsSync(requested)){response.writeHead(404);response.end();return;}
  response.setHeader("Content-Type",requested.endsWith(".js")?"text/javascript":requested.endsWith(".woff2")?"font/woff2":"text/html");response.end(fs.readFileSync(requested));
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port,results=[];let browser,reportStatus="running",reportReason=null;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  for(const width of [1536,390])for(const theme of ["light","dark"]){
   const page=await browser.newPage({viewport:{width,height:width>1000?960:844},deviceScaleFactor:1}),errors=[],external=[];
   page.on("pageerror",error=>errors.push(error.message));page.setDefaultTimeout(10000);
   await page.route("**/*",route=>{if(new URL(route.request().url()).origin===origin)return route.continue();if(route.request().url()===fixtureFontStylesheet&&route.request().resourceType()==="stylesheet")return route.fulfill({status:200,contentType:"text/css",body:"/* Fixture font stylesheet; local appearance fonts remain available. */"});external.push(route.request().url());return route.abort();});
   await page.goto(origin+"/?page=customers&theme="+theme+"&scenario=connection-status");
   await page.locator('.j-shell[data-theme="'+theme+'"]').waitFor();const rows=page.locator(".client-roster-table tbody>tr");await rows.first().waitFor();
   assert.equal(await rows.count(),6);assert.equal(await page.locator(".roster-kpi").count(),6);
   assert.equal(await rows.locator(".connection-status-line").count(),6,"One shared status per customer");
   assert.equal(await rows.locator("button.connection-pill").count(),6,"One shared control per customer");
   assert.equal(await page.locator('[name="client_secret_reveal"]').count(),6);
   const form=await page.evaluate(()=>{const form=new FormData(document.getElementById("client-list-filters"));return Object.fromEntries(["q","router","zone","sub_zone","branch","pop","package","status","limit"].map(name=>[name,form.getAll(name).length]));});
   for(const [field,count] of Object.entries(form))assert.equal(count,1,"Form has exactly one "+field);
   assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(row=>row.body?.intent==="reveal-secret").length),0,"Page load does not fetch secrets");
   const eye=rows.first().locator('[name="client_secret_reveal"]');await eye.click();await rows.first().locator(".client-secret-value").waitFor();
   assert.equal(await rows.first().locator(".client-secret-value").innerText(),"fixture-only-pppoe-secret");
   assert.equal(await eye.evaluate(element=>document.activeElement===element),true,"The reveal eye retains focus while its request completes");
   const request=await page.evaluate(()=>window.__fixtureRequests.filter(row=>row.body?.intent==="reveal-secret"));
   assert.equal(request.length,1);assert.equal(request[0].url,"/customers/1/edit");assert.equal(request[0].method,"POST");
   await page.locator('input[name="q"][form="client-list-filters"]').focus();await page.waitForFunction(()=>!document.querySelector(".client-secret-value"));
   assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes("fixture-only-pppoe-secret")),false,"Secret never enters local storage");
   const live=rows.nth(5).locator(".connection-status-line");await live.scrollIntoViewIfNeeded();const before=await live.innerText();
   await page.waitForFunction(before=>document.querySelectorAll(".client-roster-table tbody>tr .connection-status-line")[5]?.innerText!==before,before,{timeout:3500});
   assert.match(await live.innerText(),/●\s*\d{2,}\.\d{2}\.\d{2}\.\d{2}/,"Frozen uptime still ticks");
   const measurements=await page.evaluate(()=>({documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,
    search:(()=>{const input=document.querySelector('.roster-filterbar input[name="q"]'),style=getComputedStyle(input),context=document.createElement('canvas').getContext('2d');context.font=style.font;return {width:input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),required:context.measureText(input.placeholder).width};})(),
    filters:[...document.querySelectorAll(".roster-filterbar select")].map(element=>{const rect=element.getBoundingClientRect();return {name:element.name,width:rect.width,left:rect.left,right:rect.right};}),
    statuses:[...document.querySelectorAll(".connection-status-line")].map(element=>{const style=getComputedStyle(element);return {status:element.dataset.connectionStatus,font:parseFloat(style.fontSize),color:style.color,client:element.clientWidth,scroll:element.scrollWidth};})}));
   assert.ok(measurements.documentWidth<=width+1&&measurements.bodyWidth<=width+1,"Client workspace fits viewport");
   assert.ok(measurements.search.width>=measurements.search.required,"The full search placeholder fits its input");
   for(const filter of measurements.filters)assert.ok(filter.width>40&&filter.left>=-1&&filter.right<=width+1,filter.name+" filter is fully available");
   for(const status of measurements.statuses){assert.ok(status.font>=10&&status.font<=11);assert.ok(status.scroll<=status.client+1,"Timer remains within own width");}
   await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(output,theme+"-"+width+".png"),fullPage:true});
   assert.deepEqual(errors,[],"No runtime errors");assert.deepEqual(external,[],"No external requests");
   results.push({width,theme,status:"passed",measurements});console.log("PASS actual Client List browser "+width+" "+theme);await page.close();
  }
  reportStatus="passed";
 }catch(error){
  reportStatus=browser?"failed":"blocked";reportReason=browser?String(error.message).split("\n")[0]:"Chromium could not launch in this environment; no browser case was executed.";throw error;
 }finally{
  fs.writeFileSync(path.join(output,"browser-results.json"),JSON.stringify({status:reportStatus,reason:reportReason,cases:results},null,2));await browser?.close();await new Promise(resolve=>server.close(resolve));fs.rmSync(buildDirectory,{recursive:true,force:true});
 }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
