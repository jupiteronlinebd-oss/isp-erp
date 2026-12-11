// Render the actual four list routes. Only synthetic fixture data; no production requests.
// This geometry suite does not replace visual acceptance against owner's screenshots.
const {chromium}=require("playwright");
const {buildPreview}=require("./client-roster-preview.cjs");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http");
const assert=require("node:assert/strict");

(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"jupiter-4-list-"));
 const evidence=path.join("artifacts","client-roster","four-list-matrix");
 fs.mkdirSync(evidence,{recursive:true});
 let server,browser;
 try{
  await buildPreview(dir,{brandPages:true});
  server=http.createServer((req,res)=>{
   const target=new URL(req.url,"http://fixture.invalid").pathname==="/app.js"?"app.js":"index.html";
   res.setHeader("content-type",target==="app.js"?"application/javascript":"text/html");
   res.end(fs.readFileSync(path.join(dir,target)));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  let completed=0;
  // Theme colours belong to the shared shell, not individual list pages.
  // Billing is the accepted same-width, same-theme baseline for every route.
  const shellBaseline=new Map();
  for(const view of ["billing","customers","monitoring","left"])
   for(const width of [360,390,412,980,1024,1280,1440,1536])
    for(const theme of ["light","dark"]){
     const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
     const errors=[];
     page.on("pageerror",e=>errors.push(e.message));
     await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
     try{
      await page.goto(origin+"/?page="+view+"&theme="+theme+"&scenario=connection-status",{waitUntil:"domcontentloaded"});
      const root=view==="left"?"[data-billing-reference-list=left]":"[data-staff-list-root]";
      await page.locator(root).first().waitFor();
      // The accepted Billing phone view collapses status pills by default.
      // Exercise the REAL Filter control; never force hidden CSS visible or
      // treat the presence of a hidden nav as a passing interaction.
      const quick=page.locator(root+" .billing-reference-quickbar").first();
      await quick.waitFor({state:"attached"});
      if(!(await quick.isVisible())){
       const toggle=page.locator(root+" .ref-mobile-filter, "+root+" .ref-client-filter").first();
       assert.ok(await toggle.isVisible(),view+" "+width+" "+theme+" must expose an accessible filter toggle when the quick pills are collapsed");
       assert.equal(await toggle.getAttribute("aria-expanded"),"false",view+" phone filters start collapsed");
       await toggle.click();
       assert.equal(await toggle.getAttribute("aria-expanded"),"true",view+" clicking Filter expands the real panel");
      }
      await quick.waitFor({state:"visible",timeout:5000});
      const result=await page.evaluate(view=>{
       const root=view==="left"?document.querySelector("[data-billing-reference-list=left]"):document.querySelector("[data-staff-list-root]");
       const quick=root.querySelector(".billing-reference-quickbar");
       const actions=root.querySelector(".billing-reference-actions");
       const filter=root.querySelector(".billing-reference-filterbar");
       const result=root.querySelector(view==="left"?"[data-left-list-results]":"[data-staff-results]");
       const table=root.querySelector(view==="left"?"table.left-card-table":"table.client-roster-table");
       const scroll=table?.closest(view==="left"?".left-billing-scroll":".client-roster-wrap");
       const rect=e=>e?.getBoundingClientRect();
       const q=rect(quick),f=rect(filter),r=rect(root);
       const rowCount=view==="left"?root.querySelectorAll("tr[data-left-row]").length:root.querySelectorAll("tbody tr[data-client-id]").length;
       return {bodyOverflow:document.documentElement.scrollWidth-innerWidth,rootWidth:r?.width||0,
        quickVisible:!!q&&q.width>0&&q.height>0,filtersVisible:!!f&&f.width>0&&f.height>0,
        ordered:!!q&&!!f&&q.top<=f.top,actions:!!actions,results:!!result,table:!!table,
        rowCount,scrollable:!!scroll,scrollWidth:scroll?.scrollWidth||0,clientWidth:scroll?.clientWidth||0,
        isRealLeft:view!=="left"||!!root.querySelector("tr[data-left-row] [data-left-field=recovery]"),
        badPage:view==="left"&&!!root.querySelector("#customer-list-table"),
        theme:getComputedStyle(document.documentElement).colorScheme
       };
      },view);
      assert.ok(result.quickVisible&&result.filtersVisible&&result.ordered,view+" actual canonical quick/filter DOM "+width+" "+theme+" "+JSON.stringify(result));
      assert.ok(result.actions&&result.results&&result.table&&result.rowCount>0&&result.scrollable,view+" real populated list "+width+" "+theme+" "+JSON.stringify(result));
      assert.ok(result.bodyOverflow<=2,view+" horizontal scroll belongs inside list, not document "+width+" "+theme+" "+JSON.stringify(result));
      assert.ok(result.isRealLeft&&!result.badPage,view+" genuine Left route, not Client fallback");
      assert.deepEqual(errors,[],view+" runtime errors "+width+" "+theme);
      const shell=await page.evaluate(()=>{
       const parts=[".j-sidebar",".j-topbar"];
       return Object.fromEntries(parts.map(selector=>{
        const el=document.querySelector(selector);
        assertShellElement(el,selector);
        const style=getComputedStyle(el);
        return [selector,{backgroundColor:style.backgroundColor,backgroundImage:style.backgroundImage,color:style.color,borderColor:style.borderColor}];
       }));
       function assertShellElement(el,selector){if(!el)throw Error("Missing shared shell "+selector)}
      });
      const shellKey=width+"-"+theme;
      if(view==="billing")shellBaseline.set(shellKey,shell);
      else assert.deepEqual(shell,shellBaseline.get(shellKey),view+" must preserve Billing sidebar and top-header colours at "+shellKey);
      await page.screenshot({path:path.join(evidence,view+"-"+width+"-"+theme+".png"),fullPage:false});
      completed++;
     }finally{await page.close()}
    }
  // Status navigation is deliberately separate from the Billing-filter landmark.
  for(const width of [390,1440])for(const theme of ["light","dark"]){
    const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
    const errors=[];page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    try{
      const url=origin+"/?page=customers&theme="+theme+"&scenario=client-status-views";
      await page.goto(url,{waitUntil:"domcontentloaded"});
      const nav=page.locator("[data-client-status-views]");
      await nav.waitFor({state:"visible"});
      assert.equal(await nav.locator("a[href*='client_view=']").count(),7);
      await nav.locator('a[href="/customers?client_view=all"]').click();
      await page.locator('input[name="client_view"][value="all"]').waitFor({state:"attached"});
      const legacyLeft=page.locator('[data-client-id="999"]');
      assert.equal(await legacyLeft.count(),1);
      assert.equal((await legacyLeft.locator('.customer-status').textContent()).trim(),'Left','Legacy billing active must not appear as the current status in All');
      await nav.locator('a[href="/customers?client_view=left"]').click();
      const selected=await page.locator("#client-list-filters").evaluate(form=>new FormData(form).get("client_view"));
      assert.equal(selected,"left");
      assert.equal(await nav.locator('a[href="/customers/left"]').count(),1);
      assert.equal(await page.locator("[data-staff-results] tr[data-client-id]").count(),1);
      assert.equal((await legacyLeft.locator(".customer-status").textContent()).trim(),"Left");
      assert.equal(await page.locator("[data-client-status-views] .billing-reference-quickbar").count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth<=2));
      assert.deepEqual(errors,[]);
      await page.screenshot({path:path.join(evidence,"client-status-left-"+width+"-"+theme+".png"),fullPage:false});
      await page.goto(url+"&deny_status=1",{waitUntil:"domcontentloaded"});
      await page.locator("#client-list-filters").waitFor({state:"attached"});
      assert.equal(await nav.count(),0);
    }finally{await page.close()}
  }
  assert.equal(completed,64);
  console.log("PASS actual four-route visual geometry: 4 lists x 8 widths x 2 themes = "+completed+" screenshots");
 }finally{
  await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1});
