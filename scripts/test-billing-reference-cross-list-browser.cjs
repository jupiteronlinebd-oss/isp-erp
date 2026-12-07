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
  // The old test compared only the four list routes, all of which inherited
  // the same WRONG list-only palette. Compare each one against a non-list
  // Configuration route as well; this catches sidebar/header color jumps.
  const chrome=page=>page.evaluate(()=>{
   const selectors=[".j-sidebar",".j-topbar"];
   return Object.fromEntries(selectors.map(selector=>{
    const el=document.querySelector(selector);
    if(!el)throw Error("Missing shared shell "+selector);
    const css=getComputedStyle(el);
    const r=el.getBoundingClientRect();
    return [selector,{backgroundColor:css.backgroundColor,backgroundImage:css.backgroundImage,color:css.color,borderColor:css.borderColor,
     display:css.display,height:Math.round(r.height*10)/10,paddingTop:css.paddingTop,paddingBottom:css.paddingBottom,borderBottomWidth:css.borderBottomWidth}];
   }));
  });
  // The sidebar is intentionally hidden on phone/tablet widths.
  // Open it with the real menu button, verify it and close it before
  // screenshotting; compare actual shown chrome with Configuration.
  const assertClosedDrawer=async(page,phase)=>{
   const result=await page.evaluate(()=>{
    const roots=[document.querySelector(".j-sidebar"),document.querySelector(".j-sidebar-backdrop")].filter(Boolean);
    const paint=roots.flatMap(root=>[root,...root.querySelectorAll("*")]).filter(el=>{
     const r=el.getBoundingClientRect(),css=getComputedStyle(el);
     return css.display!=="none"&&css.visibility==="visible"&&Number(css.opacity)>0&&r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight;
    }).map(el=>el.tagName+"."+String(el.getAttribute("class")||""));
    const hits=[];
    for(const x of [8,Math.floor(innerWidth/2),innerWidth-8])for(const y of [8,Math.floor(innerHeight/2),innerHeight-8]){
     const hit=document.elementFromPoint(x,y);
     if(roots.some(root=>hit&&root.contains(hit)))hits.push([x,y]);
    }
    return {paint,hits};
   });
   assert.deepEqual(result,{paint:[],hits:[]},phase+" closed drawer descendants and backdrop must not paint or intercept the page");
  };
  const assertLeftCurrent=async(sidebar,view)=>{
   if(view!=="left")return;
   const links=sidebar.locator('a[href="/customers"],a[href="/customers/left"]');
   assert.equal(await links.count(),2,"Both permitted Client and Left list destinations remain available");
   const states=await links.evaluateAll(nodes=>nodes.map(a=>({path:new URL(a.href).pathname,current:a.getAttribute("aria-current")==="page",active:a.classList.contains("active")})));
   assert.deepEqual(states.filter(s=>s.current||s.active).map(s=>s.path),["/customers/left"],"Left roster must not also highlight ordinary Client List");
  };
  const visibleChrome=async(page,width,view)=>{
   const sidebar=page.locator(".j-sidebar").first();
   await sidebar.waitFor({state:"attached"});
   if(width>=1101){
    await sidebar.waitFor({state:"visible"});
    await assertLeftCurrent(sidebar,view);
    return chrome(page);
   }
   const toggle=page.locator(".j-menu-toggle").first();
   await toggle.waitFor({state:"visible"});
   assert.equal(await toggle.getAttribute("aria-expanded"),"false","narrow sidebar begins closed");
   assert.equal(await sidebar.isVisible(),false,"closed sidebar is hidden");
   await assertClosedDrawer(page,"before open");
   await toggle.click();
   await sidebar.waitFor({state:"visible",timeout:6000});
   assert.equal(await toggle.getAttribute("aria-expanded"),"true","menu toggles open");
   await assertLeftCurrent(sidebar,view);
   const measured=await chrome(page);
   const backdrop=page.locator(".j-sidebar-backdrop.j-backdrop-open").first();
   if(await backdrop.count())await backdrop.click({position:{x:width-8,y:400}});
   else await toggle.click();
   await sidebar.waitFor({state:"hidden",timeout:6000});
   assert.equal(await toggle.getAttribute("aria-expanded"),"false","menu closes");
   await assertClosedDrawer(page,"after close");
   return measured;
  };
  const nonListChrome=new Map(),shellBaseline=new Map(),billingRowHeight=new Map(),billingKpiGeometry=new Map();
  for(const width of [360,390,412,980,1024,1280,1440,1536])
   for(const theme of ["light","dark"]){
    const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
    try{
     await page.goto(origin+"/?page=configuration&theme="+theme+"&scenario=connection-status",{waitUntil:"domcontentloaded"});
     await page.locator(".j-sidebar").first().waitFor({state:"attached"});
     nonListChrome.set(width+"-"+theme,await visibleChrome(page,width));
    }finally{await page.close()}
   }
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
      // Prove a single canonical design token reaches the actual four routes.
      // Preserve the accepted layout: restore the test value before geometry QA.
      const workspaceKey=view==="customers"?"clients":view;
      const sharedRoot=page.locator('[data-billing-reference-workspace="'+workspaceKey+'"][data-billing-reference-master="billing"]');
      assert.equal(await sharedRoot.count(),1,view+" must use the shared Billing-reference workspace root");
      assert.equal(await sharedRoot.getAttribute("data-billing-reference-status"),view==="left"?"left":"all",view+" base view stays in the same design contract");
      const tokenProof=await sharedRoot.evaluate(el=>{
       const pill=el.querySelector(".billing-reference-pills>a");
       if(!pill)throw Error("Missing actual canonical quick-filter control");
       const token="--billing-reference-pill-radius";
       const before=getComputedStyle(pill).borderTopLeftRadius,previous=el.style.getPropertyValue(token),priority=el.style.getPropertyPriority(token);
       try{
        el.style.setProperty(token,"23px");
        return {before,after:getComputedStyle(pill).borderTopLeftRadius};
       }finally{
        if(previous)el.style.setProperty(token,previous,priority);else el.style.removeProperty(token);
       }
      });
      assert.equal(tokenProof.before,width<=800?"8px":"20px",view+" preserves Billing's canonical responsive quick-pill radius at "+width+" "+theme);
      assert.equal(tokenProof.after,"23px",view+" must automatically inherit a shared Billing-reference design token change");
      // This is a real desktop-grid bootstrap check, not a source-only
      // selector check. The legacy tablet CSS hid Monitoring's header
      // before its width-based personalization could initialize at 1024px.
      if(width>=1000&&view!=="left"){
       const id=view==="billing"?"billing-list-table":view==="customers"?"customer-list-table":"monitoring-list-table";
       const table=page.locator("#"+id);
       try{
        await table.locator("thead").waitFor({state:"visible",timeout:5000});
        await page.waitForFunction(id=>{
         const t=document.getElementById(id);
         return t?.dataset.personalGrid==="true"&&Array.from(t.tHead?.rows[0]?.cells||[]).some(th=>th.dataset.staffCol&&th.getBoundingClientRect().width>.5);
        },id,{timeout:5000});
       }catch(error){
        const diagnostic=await table.evaluate(t=>({grid:t.dataset.personalGrid||null,flat:t.dataset.flatLedger||null,headerDisplay:t.tHead?getComputedStyle(t.tHead).display:null,columns:Array.from(t.tHead?.rows[0]?.cells||[]).map(th=>({key:th.dataset.staffCol||th.dataset.ledgerKey||th.dataset.rosterGroup||null,width:th.getBoundingClientRect().width,display:getComputedStyle(th).display}))}));
        throw new Error(view+" desktop grid bootstrap failed "+width+" "+theme+" "+JSON.stringify(diagnostic),{cause:error});
       }
      }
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
       const rows=[...root.querySelectorAll(view==="left"?"tbody>tr[data-left-row]":"tbody>tr[data-client-id]")].filter(el=>rect(el)?.height>0).slice(0,4);
       const rowHeights=rows.map(el=>Math.round(rect(el).height*10)/10);
       const kpis=[...root.querySelectorAll("[data-staff-kpis]>[data-summary-card]")].filter(el=>rect(el)?.height>0).slice(0,4).map(el=>({x:rect(el).x,y:rect(el).y,width:rect(el).width,height:rect(el).height}));
       const rowCount=view==="left"?root.querySelectorAll("tr[data-left-row]").length:root.querySelectorAll("tbody tr[data-client-id]").length;
       return {bodyOverflow:document.documentElement.scrollWidth-innerWidth,rootWidth:r?.width||0,
        quickVisible:!!q&&q.width>0&&q.height>0,filtersVisible:!!f&&f.width>0&&f.height>0,
        ordered:!!q&&!!f&&q.top<=f.top,actions:!!actions,results:!!result,table:!!table,
        rowCount,rowHeights,kpis,scrollable:!!scroll,scrollWidth:scroll?.scrollWidth||0,clientWidth:scroll?.clientWidth||0,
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
      const shell=await visibleChrome(page,width,view);
      const shellKey=width+"-"+theme;
      assert.deepEqual(shell,nonListChrome.get(shellKey),view+" sidebar/top-header palette must match Configuration (not merely other list routes) "+shellKey);
      if(view==="billing"){
       shellBaseline.set(shellKey,shell);
       if(result.rowHeights.length)billingRowHeight.set(shellKey,result.rowHeights.slice().sort((a,b)=>a-b)[Math.floor(result.rowHeights.length/2)]);
      }else{
       assert.deepEqual(shell,shellBaseline.get(shellKey),view+" must preserve Billing sidebar and top-header colours at "+shellKey);
      }
      if(width>=1280&&result.rowHeights.length&&view!=="billing"){
       const median=result.rowHeights.slice().sort((a,b)=>a-b)[Math.floor(result.rowHeights.length/2)];
       const accepted=billingRowHeight.get(shellKey);
       const maximum=view==="left"?Math.max(90,accepted*2):Math.max(82,accepted*1.85);
       assert.ok(median<=maximum,view+" is not Billing-density compact at "+shellKey+": median "+median+"px vs Billing "+accepted+"px (limit "+maximum+"px)");
      }
      if(width<=412&&view!=="left"){
       // The CURRENT, APPROVED Billing view is the sole reference: it uses
       // four compact cards side by side in a horizontally scrolling ribbon.
       // Compare actual other-list geometry to rendered Billing; never
       // change Billing dimensions to accommodate a hardcoded fixture.
       assert.equal(result.kpis.length,4,view+" must show four permitted first-row KPI cards "+width+" "+theme);
       const first=result.kpis[0];
       assert.ok(result.kpis.every(card=>card.width>0&&card.height>0&&Math.abs(card.y-first.y)<=3),
        view+" must keep the first four KPI cards on one compact row "+width+" "+theme+" "+JSON.stringify(result.kpis));
       const gaps=result.kpis.slice(1).map((card,i)=>card.x-(result.kpis[i].x+result.kpis[i].width));
       assert.ok(gaps.every(gap=>gap>=-1&&gap<=12),
        view+" KPI cards must not overlap or have unapproved gaps "+width+" "+theme+" "+JSON.stringify(gaps));
       if(view==="billing")billingKpiGeometry.set(shellKey,result.kpis);
       else{
        const accepted=billingKpiGeometry.get(shellKey);
        assert.ok(accepted&&accepted.length===4,"Billing must be measured before comparing "+view+" "+shellKey);
        for(let i=0;i<4;i++){
         const card=result.kpis[i],reference=accepted[i];
         assert.ok(Math.abs(card.width-reference.width)<=10&&
          Math.abs((card.x-first.x)-(reference.x-accepted[0].x))<=12,
          view+" KPI "+(i+1)+" must match measured Billing card widths and gaps "+shellKey+
          ": got "+JSON.stringify(card)+", Billing "+JSON.stringify(reference));
        }
       }
      }
      // Test rendered ink against the composited actual cell surface, not a
      // hardcoded light palette. Canvas normalizes CSS Color 4 color-mix results.
      if(width>=801){
       const contrast=await page.evaluate(view=>{
        const table=document.querySelector(view==="left"?"table.left-card-table":view==="billing"?"#billing-list-table":view==="customers"?"#customer-list-table":"#monitoring-list-table");
        const canvas=document.createElement("canvas");canvas.width=canvas.height=1;const ctx=canvas.getContext("2d",{willReadFrequently:true});
        const rgba=value=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];};
        const blend=(fg,bg)=>fg.slice(0,3).map((n,i)=>n*(fg[3]/255)+bg[i]*(1-fg[3]/255)).concat(255);
        const luminance=rgb=>rgb.slice(0,3).map(n=>{const v=n/255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;}).reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
        const background=el=>{const stack=[];for(let n=el;n;n=n.parentElement)stack.unshift(n);return stack.reduce((bg,n)=>blend(rgba(getComputedStyle(n).backgroundColor),bg),[255,255,255,255]);};
        const visible=el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return r.width>0&&r.height>0&&s.visibility==="visible"&&s.display!=="none";};
        let checked=0;const failures=[];
        const inspect=(el,style,label,min)=>{const bg=background(el),fg=blend(rgba(style.color),bg),a=luminance(fg),b=luminance(bg),ratio=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);checked++;if(ratio<min)failures.push({label,ratio:Number(ratio.toFixed(2)),color:style.color,background:bg});};
        for(const th of table?.querySelectorAll("thead th")||[]){
         if(!visible(th))continue;
         const style=getComputedStyle(th),label=th.textContent.trim();
         if(label&&parseFloat(style.fontSize)>0)inspect(th,style,label,4.5);
         const pseudo=getComputedStyle(th,"::before");
         if(pseudo.display!=="none"&&!["none","normal",'""',"''"].includes(pseudo.content)&&parseFloat(pseudo.fontSize)>0)inspect(th,pseudo,pseudo.content,4.5);
         for(const sort of th.querySelectorAll(".staff-sort"))if(visible(sort))inspect(sort,getComputedStyle(sort),"sort "+label,3);
        }
        return {checked,failures};
       },view);
       if(width>=1000)assert.ok(contrast.checked>0,view+" visible desktop header labels "+width+" "+theme+" "+JSON.stringify(contrast));
       assert.deepEqual(contrast.failures,[],view+" readable header and sort contrast "+width+" "+theme+" "+JSON.stringify(contrast));
      }
      if(view==="monitoring"&&width<=412){
       const lines=await page.locator("#monitoring-list-table .connection-status-line:visible").evaluateAll(nodes=>nodes.map(el=>{
        const b=el.getBoundingClientRect(),label=el.querySelector("span:last-child"),range=document.createRange();range.selectNodeContents(label);
        const glyphs=[...range.getClientRects()].filter(r=>r.width>0);
        const cell=el.closest('td[data-roster-group="control"]').getBoundingClientRect();
        return {text:label.textContent,font:parseFloat(getComputedStyle(el).fontSize),oneLine:glyphs.length===1,fits:glyphs.every(r=>r.left>=b.left-1&&r.right<=b.right+1)&&el.scrollWidth<=el.clientWidth+1&&b.left>=cell.left-1&&b.right<=cell.right+1};
       }));
       assert.ok(lines.length>0,"Monitoring renders its existing independent connection observations");
       assert.ok(lines.every(l=>l.oneLine&&l.fits&&l.font>=10&&l.font<=11),"Monitoring status must fit on one readable compact line "+width+" "+theme+" "+JSON.stringify(lines));
      }
      await page.screenshot({path:path.join(evidence,view+"-"+width+"-"+theme+".png"),fullPage:false});
      // Enforce the existing release-build Monitoring 360px limit here too.
      // This prevents a passing Oracle matrix from masking a known release failure.
      if(view==="monitoring"&&width===360){
       const geometry=await page.locator("#monitoring-list-table tbody>tr[data-client-id]").first().evaluate(row=>{
        const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom}};
        const css=getComputedStyle(row),portrait=row.querySelector(".roster-avatar"),control=row.querySelector("td[data-roster-group=control]");
        return {height:rect(row).height,tracks:css.gridTemplateRows,gap:css.rowGap,padding:css.padding,portrait:portrait?rect(portrait):null,control:control?rect(control):null,cells:[...row.querySelectorAll(":scope>td[data-roster-group]")].map(e=>({group:e.dataset.rosterGroup,...rect(e),padding:getComputedStyle(e).padding})).filter(e=>e.width>0&&e.height>0)};
       });
       console.log("Monitoring 360 compact geometry "+theme+" "+JSON.stringify(geometry));
       assert.ok(geometry.height<=155,"Collapsed Monitoring should match Billing compact card density at "+theme+": "+JSON.stringify(geometry));
       if(geometry.portrait?.height&&geometry.control?.height)assert.ok(geometry.portrait.bottom<=geometry.control.y+1,"Portrait and preserved connection control must not overlap "+theme+" "+JSON.stringify(geometry));
      }
      completed++;
     }finally{await page.close()}
    }
  assert.equal(completed,64);
  // All five ordinary Billing Status views render through the SAME route root;
  // Left is already covered at all 16 viewport/theme combinations above.
  // These fixtures check visual propagation; actual data scope is tested in
  // the real Client and Billing loader suites, not inferred from a mock.
  let statusCases=0;
  for(const status of ["pending","active","free","personal","inactive"])
   for(const view of ["billing","customers"])
    for(const width of [360,1440])
     for(const theme of ["light","dark"]){
      const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
       await page.goto(origin+"/?page="+view+"&theme="+theme+"&scenario=connection-status&status_fixture=1&billing_status="+status,{waitUntil:"domcontentloaded"});
       const workspace=view==="billing"?"billing":"clients";
       const root=page.locator('[data-billing-reference-workspace="'+workspace+'"][data-billing-reference-master="billing"][data-billing-reference-status="'+status+'"]');
       await root.waitFor();
       // Open the actual controls before inspecting the status field: Billing
       // conditionally mounts its advanced form; Client uses a native details
       // panel behind the Filter drawer. Never force these controls visible.
       const quick=root.locator(".billing-reference-quickbar").first();
       if(!(await quick.isVisible())){
        const toggle=root.locator(".ref-mobile-filter,.ref-client-filter").first();
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-expanded"),"true");
       }
       await quick.waitFor({state:"visible",timeout:5000});
       const statusSelect=root.locator('select[name="billing_status"]');
       if(view==="billing"){
        const advanced=root.locator('.bl-advanced-toggle[aria-controls="billing-advanced-filters"]');
        assert.equal(await advanced.getAttribute("aria-expanded"),"false","Billing advanced filters initially collapsed");
        await advanced.click();
        assert.equal(await advanced.getAttribute("aria-expanded"),"true","Open Billing advanced filters through the real button");
       }else{
        const drawer=root.locator(".ref-client-filter");
        if(await drawer.getAttribute("aria-expanded")==="false")await drawer.click();
        assert.equal(await drawer.getAttribute("aria-expanded"),"true","Open Client filter drawer through the real button");
        const advanced=root.locator("#client-list-filters>.list-filters");
        assert.equal(await advanced.getAttribute("open"),null,"Client advanced filters initially collapsed");
        await advanced.locator(":scope>summary").click();
        assert.notEqual(await advanced.getAttribute("open"),null,"Open Client advanced filters through its real summary");
       }
       await statusSelect.waitFor({state:"visible",timeout:5000});
       assert.equal(await statusSelect.count(),1,"Exactly one real Billing Status selector");
       assert.equal(await statusSelect.inputValue(),status,"Selected Billing Status follows the route filter");
       assert.ok(!(await statusSelect.locator("option").evaluateAll(options=>options.map(o=>o.value.toLowerCase()))).includes("left"),"Left is excluded from ordinary status filters");
       // The connection-status scenario intentionally seeds six customers:
       // the sixth (ID 6) maps to Pending alongside ID 1. Assert exact IDs
       // rather than a blanket row count or a non-empty result.
       const expectedIds={pending:["1","6"],active:["2"],free:["3"],personal:["4"],inactive:["5"]}[status];
       const renderedIds=await root.locator("tbody>tr[data-client-id]").evaluateAll(rows=>rows.map(row=>row.dataset.clientId).sort());
       assert.deepEqual(renderedIds,expectedIds,"Render exactly the corresponding scoped synthetic status rows");
       if(view==="billing"){
        await root.locator(".bl-advanced-toggle").click();
        assert.equal(await root.locator("#billing-advanced-filters").count(),0,"Billing advanced form closes");
       }else{
        const advanced=root.locator("#client-list-filters>.list-filters");
        await advanced.locator(":scope>summary").click();
        assert.equal(await advanced.getAttribute("open"),null,"Client advanced form closes");
       }
       await quick.waitFor({state:"visible",timeout:5000});
       const proof=await root.evaluate(el=>{
        const pill=el.querySelector(".billing-reference-pills>a"),token="--billing-reference-pill-radius";
        if(!pill)throw Error("Missing shared quick filter");
        const value=el.style.getPropertyValue(token),priority=el.style.getPropertyPriority(token),before=getComputedStyle(pill).borderTopLeftRadius;
        try{el.style.setProperty(token,"23px");return {before,radius:getComputedStyle(pill).borderTopLeftRadius,overflow:document.documentElement.scrollWidth-innerWidth};}
        finally{if(value)el.style.setProperty(token,value,priority);else el.style.removeProperty(token);}
       });
       assert.equal(proof.before,width<=800?"8px":"20px",status+" "+view+" preserves Billing's responsive quick-pill radius");
       assert.equal(proof.radius,"23px",status+" "+view+" inherits the Billing master design");
       assert.ok(proof.overflow<=2,status+" "+view+" must not overflow the page");
       assert.deepEqual(errors,[],status+" "+view+" browser errors");
       statusCases++;
      }finally{await page.close()}
     }
  assert.equal(statusCases,40);
  console.log("PASS shared design propagation for all five Billing Status filters: "+statusCases+" actual route render cases; Left checked in the core matrix");
  // The owner's reported tall Client list used saved/published custom-v4
  // columns; testing only the default Billing reference hides that regression.
  let savedLayoutCases=0;
  for(const width of [1280,1440,1536])for(const theme of ["light","dark"]){
   const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
   try{
    await page.goto(origin+"/?page=customers&layout=custom-v4&theme="+theme+"&scenario=connection-status",{waitUntil:"domcontentloaded"});
    const table=page.locator("#customer-list-table[data-flat-ledger=false]");
    await table.first().waitFor();
    const first=table.locator("tbody tr[data-client-id]").first();
    const height=await first.evaluate(el=>el.getBoundingClientRect().height);
    const billing=billingRowHeight.get(width+"-"+theme);
    assert.ok(height<=Math.max(94,billing*2.1),"Saved custom Client roster is still abnormally tall at "+width+" "+theme+": "+height+"px vs Billing "+billing+"px");
    assert.ok(await first.locator(".roster-details-item").count(),"Saved layout must retain its own Details action");
    await first.locator(".list-row-actions>summary").first().click();
    await first.locator(".roster-details-item").first().click();
    assert.equal(await first.getAttribute("data-ref-expanded"),"true","Saved Client layout must expand authorized detail");
    await page.screenshot({path:path.join(evidence,"customers-custom-"+width+"-"+theme+".png"),fullPage:false});
    savedLayoutCases++;
   }finally{await page.close()}
  }
  assert.equal(savedLayoutCases,6);
  console.log("PASS actual four-route visual geometry: "+completed+" core screenshots + "+savedLayoutCases+" expanded saved-layout screens; Configuration chrome baseline at all 16 viewports");
 }finally{
  await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1});
