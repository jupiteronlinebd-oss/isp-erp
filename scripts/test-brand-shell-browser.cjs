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
  await page.setViewportSize({width:1600,height:760});
  for(const view of ["billing","customers","monitoring"]){
   await page.setViewportSize({width:view==="billing"?1645:1600,height:view==="billing"?1193:760});
   const start=origin+"/?page="+view+"&scenario=connection-status&long_label=1";await page.goto(start);
   const table=page.locator("table[data-personal-grid=true]").first(),tools=page.locator(".staff-list-tools"),header=key=>table.locator("th[data-staff-col='"+key+"']");
   await header("ledger-name").waitFor();
   if(view==="billing"){const note=await page.locator(".bl-period-note").boundingBox(),pills=await page.getByRole("navigation",{name:"Billing quick filters"}).boundingBox(),form=await page.locator(".bl-main-filters").boundingBox();assert.ok(note.y+note.height<=pills.y+1&&pills.y+pills.height<=form.y+1,"Month, quick filters and search occupy separate rows at 1645px");
   const quick=page.getByRole("navigation",{name:"Billing quick filters"});for(const name of ["Paid","Due","Partial","All clients"]){const link=quick.getByRole("link",{name:new RegExp("^"+name,"i")});const count=Number((await link.locator("b").innerText()).replace(/,/g,""));await link.click();await page.waitForFunction(n=>document.querySelectorAll("#billing-list-table tbody tr[data-client-id]").length===n,count);assert.equal(await link.getAttribute("aria-current"),"page");}}
   const expected=["select","ledger-code","ledger-username","ledger-name","ledger-phone","ledger-zone","ledger-clientType","ledger-connectionType","ledger-package","ledger-speed","ledger-expire","ledger-monthly","ledger-received","ledger-vat","ledger-due","ledger-advance","ledger-paymentDate","ledger-server","control","status","actions"];
   const actual=await table.locator("thead th[data-staff-col]").evaluateAll(cells=>cells.filter(c=>c.getBoundingClientRect().width).sort((a,b)=>a.getBoundingClientRect().x-b.getBoundingClientRect().x).map(c=>c.dataset.staffCol));assert.deepEqual(actual,expected,view+" desktop ledger order");assert.equal(await tools.getByLabel("Show entries").inputValue(),"100",view+" page size");
   const colors=await table.locator("tbody tr[data-client-id]>td:first-child").evaluateAll(cells=>cells.map(c=>getComputedStyle(c).backgroundColor));assert.ok(new Set(colors).size>=3,view+" distinct customer row colors");
   const editor=page.locator(".staff-card-editor");await editor.locator("summary").click();const available=editor.getByRole("combobox",{name:"Available cards"}),added=await available.inputValue();assert.ok(added);await editor.getByRole("button",{name:"Add card",exact:true}).click();
   const tile=page.locator('[data-summary-card="'+added+'"]'),choiceCard=editor.locator('[data-card-choice="'+added+'"]');await tile.waitFor();await choiceCard.getByRole("combobox").selectOption("large");await choiceCard.locator('input[type=color]').fill("#346ea2");await page.reload();await tile.waitFor();assert.equal(await tile.getAttribute("data-card-size"),"large");assert.equal(await tile.getAttribute("data-card-color"),"#346ea2");await editor.locator("summary").click();await choiceCard.getByRole("button",{name:/Remove card/}).click();assert.equal(await tile.count(),0);await editor.getByRole("button",{name:"Restore default cards"}).click();await editor.locator("summary").click();
   const payment=table.locator("tr[data-ref-expanded=false] .billing-status-button.unpaid:enabled").first();await payment.waitFor();
   for(const state of ["rest","hover","focus"]){if(state==="hover")await payment.hover();if(state==="focus")await payment.focus();const face=payment.locator(".staff-ledger-pay-label");assert.equal(await face.innerText(),"Pay Now");const g=await payment.evaluate(el=>{const b=el.getBoundingClientRect(),c=el.closest("td").getBoundingClientRect(),v=el.querySelector(".staff-ledger-pay-label").getBoundingClientRect();return {fit:b.x>=c.x-1&&b.right<=c.right+1&&v.x>=b.x&&v.right<=b.right+1,center:Math.abs(v.x+v.width/2-b.x-b.width/2),height:b.height}});assert.ok(g.fit&&g.center<2&&g.height>=23,view+" Pay Now fits the cell at "+state+JSON.stringify(g));}
   const menu=tools.locator(".staff-col-settings>summary"),choice=tools.locator("[data-col-choice=ledger-name]");
   const before=await header("ledger-name").boundingBox(),row=table.locator("tbody tr[data-client-id]").first(),nameCell=row.locator("td[data-ledger-key=name]"),tableBefore=await table.boundingBox();await menu.click();
   const dest=tools.getByLabel("Destination column"),extra=tools.getByLabel("Extra information",{exact:true});await dest.selectOption("name");for(const field of ["phone","address"]){await extra.selectOption(field);await tools.getByRole("button",{name:"Add information",exact:true}).click()}
   await menu.click();await nameCell.locator("[data-ledger-extra=phone]").waitFor();assert.equal(await nameCell.locator("[data-ledger-extra]").count(),2);const extraBox=await nameCell.locator("[data-ledger-extra=address]").evaluate(el=>({height:el.getBoundingClientRect().height,width:el.clientWidth,scroll:el.scrollWidth,lh:parseFloat(getComputedStyle(el).lineHeight)}));assert.ok(extraBox.height>extraBox.lh*2&&extraBox.scroll<=extraBox.width+1,"Long address wraps inside the same cell");
   const headerColor=await header("ledger-name").evaluate(el=>getComputedStyle(el).backgroundColor),rowColor=await nameCell.evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(headerColor,rowColor,"Header has its own background");
   const widthAfter=await table.boundingBox();assert.ok(Math.abs(tableBefore.width-widthAfter.width)<2,"Grouped fields do not widen the table");
   await page.reload();await nameCell.locator("[data-ledger-extra=address]").waitFor();
   await page.goto(start+"&staff=other");await header("ledger-name").waitFor();assert.equal(await nameCell.locator("[data-ledger-extra]").count(),0,"Another staff account cannot inherit combined fields");await page.goto(start);await nameCell.locator("[data-ledger-extra=address]").waitFor();await menu.click();await tools.getByRole("button",{name:"Remove information · Address",exact:true}).click();assert.equal(await nameCell.locator("[data-ledger-extra=address]").count(),0);
   await tools.getByRole("button",{name:"Restore default",exact:true}).click();assert.equal(await nameCell.locator("[data-ledger-extra]").count(),0);
await choice.getByRole("button",{name:/Move right/}).click();await menu.click();
   await page.waitForFunction(x=>document.querySelector("th[data-staff-col=ledger-name]").getBoundingClientRect().x>x+4,before.x);
   await header("ledger-name").getByRole("separator").focus();await page.keyboard.press("ArrowRight");await page.keyboard.press("ArrowRight");
   await menu.click();const width=choice.getByRole("spinbutton");await width.fill("177");await width.press("Enter");await menu.click();await page.reload();await header("ledger-name").waitFor();
   await page.waitForFunction(()=>Math.abs(document.querySelector("th[data-staff-col=ledger-name]").getBoundingClientRect().width-177)<2);
   await menu.click();await tools.getByRole("button",{name:"Restore default"}).click();await menu.click();
   const detailRow=table.locator("tbody tr[data-client-id]").nth(3);const trigger=detailRow.locator(".list-row-actions>summary");await trigger.scrollIntoViewIfNeeded();
   await trigger.evaluate(el=>{const root=el.closest("details"),panel=root.querySelector("nav"),side=document.querySelector(".j-sidebar");window.__menuFrames=[];const check=()=>{const r=panel.getBoundingClientRect();if(root.open&&r.width&&getComputedStyle(panel).visibility==="visible")window.__menuFrames.push({ready:panel.dataset.anchorReady,x:r.x,right:side.getBoundingClientRect().right,scroll:window.scrollY});};window.__menuInitialScroll=window.scrollY;let live=true;const obs=new MutationObserver(check);obs.observe(root,{attributes:true,subtree:true});const tick=()=>{if(live){check();requestAnimationFrame(tick)}};requestAnimationFrame(tick);window.__stopMenuFrames=()=>{live=false;obs.disconnect()}});
   await trigger.click();await detailRow.locator("[data-anchor-ready=true]").waitFor();await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));const frames=await page.evaluate(()=>{window.__stopMenuFrames();return window.__menuFrames});assert.ok(frames.length&&frames.every(f=>f.ready==="true"&&f.x>=f.right&&Math.abs(f.scroll-frames[0].scroll)<2),view+" action stays beside the table from the first visible frame");await detailRow.locator(".roster-details-item").click();
   const edges=await detailRow.evaluate(r=>{const row=r.getBoundingClientRect(),tb=r.closest("tbody").getBoundingClientRect(),last=Math.max(...Array.from(r.cells,c=>c.getBoundingClientRect().right));return [tb.width-row.width,row.right-last]});assert.ok(edges.every(x=>Math.abs(x)<3),view+" expanded row fills the table: "+edges);await detailRow.locator(".list-row-actions>summary").click();await detailRow.locator(".roster-details-item").click();
   const side=page.locator(".j-sidebar"),geometry=await side.boundingBox();
   const divider=await side.evaluate(el=>({width:parseFloat(getComputedStyle(el).borderInlineEndWidth),edge:getComputedStyle(el).borderInlineEndColor}));
   assert.ok(divider.width>=2,view+" sidebar divider");const inset=await page.locator(".j-content").evaluate(el=>[getComputedStyle(el).paddingLeft,getComputedStyle(el).paddingRight]);assert.equal(inset[0],inset[1]);
   await page.setViewportSize({width:1600,height:420});await page.mouse.move(1100,350);await page.mouse.wheel(0,550);await page.waitForFunction(()=>window.scrollY>10||document.querySelector(".j-main").scrollTop>10);assert.ok(Math.abs((await side.boundingBox()).y-geometry.y)<1,view+" stationary sidebar during wheel scroll");await page.setViewportSize({width:1600,height:760});
   if(view==="billing"){await page.evaluate(()=>{window.__sameListDocument=document;window.__sameBillingTable=document.querySelector("#billing-list-table")});const amount=table.locator("th[data-ledger-key=monthly] .staff-sort");for(const dir of ["asc","desc"]){await amount.click();await page.waitForURL(u=>u.searchParams.get("sort")==="monthly"&&u.searchParams.get("dir")===dir);await table.locator("tbody td[data-ledger-key=monthly]").first().waitFor();assert.ok(await page.evaluate(()=>window.__sameListDocument===document&&window.__sameBillingTable===document.querySelector("#billing-list-table")),"Sorting preserves the running document and table");const values=await table.locator("tbody td[data-ledger-key=monthly]").allTextContents(),n=values.map(x=>Number(x.replace(/[^0-9.]/g,"")));assert.ok(new Set(n).size>=2);assert.deepEqual(n,[...n].sort((a,b)=>dir==="asc"?a-b:b-a))}}
  }
  console.log("PASS three staff tables: page size 100, individual row colors, reordering, saved width, real wheel scroll and two-way amount sorting");
  for(const width of [360,1440])for(const view of ["customers","billing","monitoring","configuration","package","dashboard","analyzer","vpn","network","collector","router-settings"]){
   await page.setViewportSize({width,height:860});await page.goto(origin+"/?page="+(view==="package"?"configuration&category=package":view)+"&theme=light&scenario=connection-status");
   await page.locator(".j-shell[data-jupiter-brand]").waitFor();await page.locator(view==="dashboard"||view==="analyzer"?".central-overview":view==="network"?".router-wide-card":view==="collector"?".ref-collector-card":view==="router-settings"?"[data-section-key=mikrotik-workspace]":view==="vpn"?".vn-workspace":".j-content table tbody tr").first().waitFor({timeout:10000});
   const metrics=await page.evaluate(()=>{
    const css=q=>getComputedStyle(document.querySelector(q));
    return {bg:css(".j-content").backgroundColor,nav:css(".j-sidebar").backgroundImage,dock:css(".j-staff-dock").position,dockVisible:css(".j-staff-dock").display!=="none",bar:css(".j-topbar").backgroundImage,gradient:css(".j-topbar").getPropertyValue("--brand-gradient"),top:css(".j-topbar").position,overflow:document.documentElement.scrollWidth-innerWidth};
   });
   assert.match(metrics.nav,/16, 35, 63/);assert.match(metrics.nav,/19, 41, 75/);assert.equal(metrics.bg,"rgb(243, 246, 250)");
   assert.equal(metrics.dockVisible,width===360);assert.equal(metrics.top,"sticky");if(metrics.overflow>1)console.error(view,width,await page.evaluate(()=>[...document.querySelectorAll(".j-content *")].filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,12).map(e=>[e.tagName,e.className,Math.round(e.getBoundingClientRect().width)])));assert.ok(metrics.overflow<=1,view+" "+width+" "+JSON.stringify(metrics));
   if(width===360){assert.equal(metrics.dock,"fixed");assert.match(metrics.bar,/0, 136, 204/,JSON.stringify(metrics));assert.match(metrics.bar,/122, 35, 130/);
    const updated=await page.evaluate(()=>{const s=document.querySelector(".j-shell");s.style.setProperty("--color-primary","#117733");s.style.setProperty("--color-accent","#aa3300");return getComputedStyle(s.querySelector(".j-topbar")).backgroundImage});
    assert.match(updated,/17, 119, 51/);assert.match(updated,/170, 51, 0/);
    await page.evaluate(()=>{const s=document.querySelector(".j-shell");s.style.setProperty("--color-primary","#0088CC");s.style.setProperty("--color-accent","#7A2382")});}
   if(view==="customers"){const row=page.locator("#customer-list-table tbody>tr").first(),box=await row.boundingBox();console.log("Client List initial row",width,Math.round(box.y),Math.round(box.height));assert.ok(box.height<=(width===360?135:70),"Compact initial client row at "+width+": "+box.height);if(width===360){assert.ok(box.y<380,"Mobile filters do not push clients below the fold");}}
   if(["customers","billing","monitoring"].includes(view)){
    const row=page.locator(".client-roster-table tbody>tr").first(),menu=row.locator(".list-row-actions"),trigger=menu.locator("summary").first(),before=await row.boundingBox(),url=page.url();
    assert.equal((await trigger.innerText()).trim(),"⋯");await trigger.click();assert.ok(await menu.locator(".roster-menu-panel").isVisible());assert.equal(page.url(),url);assert.equal(await row.getAttribute("data-ref-expanded"),"false");assert.ok(Math.abs((await row.boundingBox()).height-before.height)<1,"Opening Actions keeps the same row height");
    if(width===1440){const cells=row.locator(":scope>td:visible");for(const cell of await cells.all())assert.equal(await cell.evaluate(el=>getComputedStyle(el).borderRightStyle),"solid");}
    await page.keyboard.press("Escape");assert.equal(await menu.getAttribute("open"),null);
   }
   if(view==="billing"){
    const row=page.locator("#billing-list-table tbody>tr").first();
    const layout=await row.evaluate(el=>{
      const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}};
      const get=q=>box(el.querySelector(q)),fields=["identity","package","control","status"].map(key=>get('[data-roster-group="'+key+'"]'));
      return {row:box(el),fields,cells:["state","amount","date","month","received","due"].map(key=>get(".ref-invoice-"+key)),title:box(document.querySelector(".bl-head h1")),search:box(document.querySelector(".bl-main-filters")),tools:box(document.querySelector(".bl-head-actions"))};
    });
    const [id,plan,control,action]=layout.fields,[state,amount,date,month,received,due]=layout.cells;
    if(width===360){assert.ok(layout.row.h<=120&&layout.row.y<350,"Compact first invoice on phone");assert.ok(control.x<id.x&&id.x<state.x&&state.y<amount.y&&amount.y<action.y,"Photo/control, client metadata, and payment occupy the reference columns");assert.ok(date.x>=plan.x-1&&month.w===0&&received.w===0&&due.w===0,"Secondary ledger columns are folded on mobile");assert.ok(layout.tools.y>=layout.title.y+layout.title.h-1,"Toolbar clears the Billing title");}
    else{assert.ok(layout.row.h<=55,"Compact reference ledger");assert.ok((await page.locator("#billing-list-table th[data-ledger-key=monthly]").boundingBox()).width>0);}
   }
   if(view==="billing"){const field=page.locator('[name=q][type=search]').last();assert.ok((await field.boundingBox()).width>100,"Readable billing search at "+width)}
   if(view==="package")await page.locator("tbody tr").first().getByRole("button",{name:/Edit/i}).first().click();
   if(process.env.JUPITER_BRAND_PREVIEW_DIR)await page.screenshot({path:path.join(process.env.JUPITER_BRAND_PREVIEW_DIR,view+"-"+width+".png")});
  }
  console.log("PASS actual staff shell on Clients, Billing, Billing Status, Edit Package, Analyzer, VPN, Network, MikroTik and Collectors at 360 and 1440 px, navigation, gradient, tenant color tokens and page width.");
 }finally{await browser?.close();if(server.listening)await new Promise(ok=>server.close(ok));fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
