// Real staff shell and list components at mobile and desktop widths, no production requests.
const {chromium}=require("playwright"),{buildPreview}=require("./client-roster-preview.cjs");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http"),assert=require("node:assert/strict");
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"jupiter-brand-"));
 const server=http.createServer((req,res)=>{const file=new URL(req.url,"http://fixture.invalid").pathname==="/app.js"?"app.js":"index.html";res.setHeader("content-type",file==="app.js"?"application/javascript":"text/html");res.end(fs.readFileSync(path.join(dir,file)))});
 let browser;
 try{
  await buildPreview(dir,{brandPages:true});await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const page=await browser.newPage();page.on("pageerror",err=>console.error("Preview error",page.url(),err.message));await page.route("**/*",req=>new URL(req.request().url()).origin===origin?req.continue():req.abort());
  for(const width of [360,1440])for(const view of ["customers","billing","configuration","package","analyzer","vpn"]){
   await page.setViewportSize({width,height:860});await page.goto(origin+"/?page="+(view==="package"?"configuration&category=package":view)+"&theme=light&scenario=connection-status");
   await page.locator(".j-shell[data-jupiter-brand]").waitFor();await page.locator(view==="analyzer"?".central-overview":view==="vpn"?".vn-workspace":".j-content table tbody tr").first().waitFor({timeout:10000});
   const metrics=await page.evaluate(()=>{
    const css=q=>getComputedStyle(document.querySelector(q));
    return {bg:css(".j-content").backgroundColor,nav:css(".j-sidebar").backgroundImage,dock:css(".j-staff-dock").position,dockVisible:css(".j-staff-dock").display!=="none",bar:css(".j-topbar").backgroundImage,gradient:css(".j-topbar").getPropertyValue("--brand-gradient"),top:css(".j-topbar").position,overflow:document.documentElement.scrollWidth-innerWidth};
   });
   assert.match(metrics.nav,/16, 35, 63/);assert.match(metrics.nav,/19, 41, 75/);assert.equal(metrics.bg,"rgb(243, 246, 250)");
   assert.equal(metrics.dockVisible,width===360);assert.equal(metrics.top,"sticky");assert.ok(metrics.overflow<=1,JSON.stringify(metrics));
   if(width===360){assert.equal(metrics.dock,"fixed");assert.match(metrics.bar,/0, 136, 204/,JSON.stringify(metrics));assert.match(metrics.bar,/122, 35, 130/);
    const updated=await page.evaluate(()=>{const s=document.querySelector(".j-shell");s.style.setProperty("--color-primary","#117733");s.style.setProperty("--color-accent","#aa3300");return getComputedStyle(s.querySelector(".j-topbar")).backgroundImage});
    assert.match(updated,/17, 119, 51/);assert.match(updated,/170, 51, 0/);
    await page.evaluate(()=>{const s=document.querySelector(".j-shell");s.style.setProperty("--color-primary","#0088CC");s.style.setProperty("--color-accent","#7A2382")});}
   if(view==="billing"){const field=page.locator('[name=q][type=search]').last();assert.ok((await field.boundingBox()).width>100,"Readable billing search at "+width)}
   if(view==="package")await page.locator("tbody tr").first().getByRole("button",{name:/Edit/i}).first().click();
   if(process.env.JUPITER_BRAND_PREVIEW_DIR)await page.screenshot({path:path.join(process.env.JUPITER_BRAND_PREVIEW_DIR,view+"-"+width+".png")});
  }
  console.log("PASS actual staff shell on Clients, Billing, Billing Status, Edit Package, Analyzer and VPN at 360 and 1440 px, navigation, gradient, tenant color tokens and page width.");
 }finally{await browser?.close();if(server.listening)await new Promise(ok=>server.close(ok));fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
