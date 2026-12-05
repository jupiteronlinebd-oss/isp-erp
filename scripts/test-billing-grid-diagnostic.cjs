// Temporary read-only geometry diagnostic. Synthetic fixture; no production calls.
const { buildPreview } = require("./client-roster-preview.cjs");
const { chromium } = require("playwright");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http");
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"jupiter-billing-geometry-"));
 const server=http.createServer((req,res)=>{const f=new URL(req.url,"http://fixture.invalid").pathname==="/app.js"?"app.js":"index.html";res.setHeader("content-type",f==="app.js"?"application/javascript":"text/html");res.end(fs.readFileSync(path.join(dir,f)))});
 let browser;
 try{
  await buildPreview(dir,{brandPages:true});await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
  browser=await chromium.launch({headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const origin="http://127.0.0.1:"+server.address().port;
  for(const width of [980,1024,1440,1536])for(const theme of ["light","dark"]){
    const page=await browser.newPage({viewport:{width,height:width<1100?1440:900},hasTouch:width<1100,isMobile:false}),errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",req=>new URL(req.request().url()).origin===origin?req.continue():req.abort());
    await page.goto(origin+"/?page=billing&theme="+theme+"&scenario=connection-status&long_label=1");
    await page.locator("#billing-list-table tbody tr[data-client-id]").first().waitFor();
    if(width>=1000)await page.waitForFunction(()=>document.querySelector("#billing-list-table")?.dataset.personalGrid==="true");
    const actual=await page.locator("#billing-list-table").evaluate(el=>{
      const head=[...el.querySelectorAll("thead tr:first-child th")].find(e=>(e.dataset.staffCol||e.dataset.ledgerKey||e.dataset.rosterGroup)==="actions");
      const rows=[...el.querySelectorAll("tbody tr[data-client-id]")].slice(0,3);
      const metrics=e=>{if(!e)return null;const b=e.getBoundingClientRect(),s=getComputedStyle(e);return {x:+b.x.toFixed(2),y:+b.y.toFixed(2),w:+b.width.toFixed(2),h:+b.height.toFixed(2),col:s.gridColumn,row:s.gridRow,area:s.gridArea,display:s.display,position:s.position,slot:e.style.getPropertyValue("--staff-slot"),staffCol:e.dataset.staffCol,order:s.order,width:s.width,margin:s.margin}};
      return {grid:el.dataset.personalGrid,thead:metrics(head),theadRow:metrics(el.querySelector("thead tr:first-child")),bodyRows:rows.map(row=>({row:metrics(row),actions:metrics(row.querySelector("td[data-roster-group=actions]"))})),gridColumns:rows[0]?getComputedStyle(rows[0]).gridTemplateColumns:null,template:el.style.getPropertyValue("--staff-grid-template"),viewportOverflow:document.documentElement.scrollWidth-window.innerWidth};
    });
    console.log("BILLING_GEOMETRY "+JSON.stringify({width,theme,actual,errors}));
    for(const item of actual.bodyRows){const a=item.actions,r=item.row,h=actual.thead;if(!a||!r||!h||Math.abs(a.x-h.x)>1||Math.abs(a.w-h.w)>1||a.x+a.w>r.x+r.w+1){throw Error("Billing Actions containment failed "+JSON.stringify({width,theme,head:h,cell:a,row:r}));}}
    await page.close();
  }
 }finally{await browser?.close();if(server.listening)await new Promise(ok=>server.close(ok));fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error("BILLING_DIAGNOSTIC_ERROR "+e.stack);process.exitCode=1});
